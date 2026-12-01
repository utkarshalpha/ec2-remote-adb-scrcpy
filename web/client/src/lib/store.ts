import type { Connection } from "./events";
import { USAGE_KEYS, type ServerEvent, type Snapshot, type Tone, type UsageKey, type UsagePayload } from "./protocol";

export const USAGE_HISTORY = 60; // samples; at 2 s each that is two minutes
const LOG_LIMIT = 2000;

export interface Toast {
  id: number;
  level: string;
  text: string;
}

export interface Download {
  id: string;
  name: string;
  size?: number;
}

/**
 * What the operator's last Connect click is doing. The server reports the
 * tunnel ("tunnel" events) and the snapshot ("state"), but never says in one
 * place that a connect attempt failed, so the page keeps track itself:
 *
 * - requested: sent, the server has not answered yet
 * - connecting: the server said "Connecting…" (tunnel tone pending)
 * - online: the tunnel is live and a device answered
 * - failed: the tunnel reported an error; ``error`` holds the server's reason
 */
export type ConnectPhase = "idle" | "requested" | "connecting" | "online" | "failed";

export interface ConnectAttempt {
  phase: ConnectPhase;
  port: string;
  startedAt: number | null;
  error: string | null;
}

export interface State {
  connection: Connection;
  connect: ConnectAttempt;
  snapshot: Snapshot | null;
  tunnel: { text: string; tone: Tone };
  vars: Record<string, string>;
  buttons: Record<string, { text: string; state: string }>;
  log: string[];
  toasts: Toast[];
  downloads: Download[];
  guard: { text: string; tone: Tone; rows: Array<{ name: string; value: string; tone: Tone }> };
  usage: {
    latest: UsagePayload | null;
    history: Record<UsageKey | "network_tx", Array<number | null>>;
    status: { text: string; tone: Tone };
  };
  mirror: { state: string; detail: string };
  mirrorRestart: number;
}

const emptyHistory = () =>
  Object.fromEntries([...USAGE_KEYS, "network_tx"].map((key) => [key, [] as Array<number | null>])) as State["usage"]["history"];

const idleAttempt: ConnectAttempt = { phase: "idle", port: "", startedAt: null, error: null };

export const initialState: State = {
  connection: "connecting",
  connect: idleAttempt,
  snapshot: null,
  tunnel: { text: "Disconnected", tone: "idle" },
  vars: {},
  buttons: {},
  log: [],
  toasts: [],
  downloads: [],
  guard: { text: "", tone: "idle", rows: [] },
  usage: { latest: null, history: emptyHistory(), status: { text: "Paused", tone: "idle" } },
  mirror: { state: "stopped", detail: "" },
  mirrorRestart: 0,
};

export type Action =
  | { type: "server"; event: ServerEvent }
  | { type: "connection"; connection: Connection }
  | { type: "connect-request"; port: string; at: number }
  | { type: "disconnect-request" }
  | { type: "usage-wanted"; on: boolean }
  | { type: "toast"; level: string; text: string }
  | { type: "dismiss-toast"; id: number }
  | { type: "clear-log" }
  | { type: "local-log"; text: string };

let toastId = 0;

/**
 * The port as web/session.py reads it (cdc_connection.parse_endpoint): a bare
 * number, "host:17002", or a whole ssh command with the port in it.
 */
export function parsePort(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const valid = (digits: string) => {
    const port = Number(digits);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  };
  if (/^\d+$/.test(text)) return valid(text);
  const colon = /:(\d{2,5})\b/.exec(text);
  if (colon) return valid(colon[1]);
  const bare = /\b(\d{4,5})\b/.exec(text);
  if (bare) return valid(bare[1]);
  return null;
}

/** True while a Connect click is still waiting for the server's verdict. */
export function isConnecting(state: Pick<State, "connect">): boolean {
  return state.connect.phase === "requested" || state.connect.phase === "connecting";
}

function addToast(state: State, level: string, text: string): State {
  toastId += 1;
  return { ...state, toasts: [...state.toasts.slice(-4), { id: toastId, level, text }] };
}

function appendLog(log: string[], text: string): string[] {
  const next = log.length >= LOG_LIMIT ? log.slice(log.length - LOG_LIMIT + 1) : log.slice();
  next.push(text);
  return next;
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "connection":
      if (action.connection !== "open" && action.connection !== "connecting" && isConnecting(state)) {
        // The answer to the connect would have come over this socket.
        return {
          ...state,
          connection: action.connection,
          connect: { ...state.connect, phase: "failed", error: "The console connection dropped while connecting. Try again." },
          tunnel: { text: "Connection failed", tone: "error" },
        };
      }
      return { ...state, connection: action.connection };
    case "connect-request":
      return {
        ...state,
        connect: { phase: "requested", port: action.port, startedAt: action.at, error: null },
        tunnel: { text: "Connecting…", tone: "pending" },
      };
    case "usage-wanted": {
      // The server reports Live / Retrying / No device while it samples, but
      // says nothing when sampling stops; the page knows, since it asked.
      const status = action.on
        ? state.usage.status.tone === "idle"
          ? { text: "Starting…", tone: "pending" }
          : state.usage.status
        : { text: "Paused", tone: "idle" };
      return { ...state, usage: { ...state.usage, status } };
    }
    case "disconnect-request":
      return { ...state, connect: { ...idleAttempt, port: state.connect.port } };
    case "toast":
      return addToast(state, action.level, action.text);
    case "dismiss-toast":
      return { ...state, toasts: state.toasts.filter((toast) => toast.id !== action.id) };
    case "clear-log":
      return { ...state, log: [] };
    case "local-log":
      return { ...state, log: appendLog(state.log, action.text) };
    case "server":
      return applyEvent(state, action.event);
  }
}

function applyEvent(state: State, event: ServerEvent): State {
  switch (event.type) {
    case "state": {
      const { type: _type, ...snapshot } = event;
      const vars = {
        ...state.vars,
        status: snapshot.status,
        current_app: snapshot.current_app,
        session_status: snapshot.session_status,
        session_detail: snapshot.session_detail,
      };
      let tunnel = state.tunnel;
      let connect = state.connect;
      if (snapshot.connected) {
        // Connected but no "Live on …" yet: the server is still reading the
        // device. A tunnel already live (say after a page reload) is online.
        if (state.tunnel.tone === "idle" || state.tunnel.tone === "error") tunnel = { text: "Connected", tone: "online" };
        if (connect.phase === "idle" || connect.phase === "failed") {
          connect = { ...connect, phase: "online", error: null };
        }
      } else if (state.tunnel.tone === "pending" || state.tunnel.tone === "error") {
        // A connect still running, or one that just failed: the server
        // follows "Connection failed" with a not-connected snapshot, and that
        // must not wipe out the failure the operator needs to read.
        tunnel = state.tunnel;
        if (connect.phase === "online") connect = { ...connect, phase: "idle" };
      } else {
        tunnel = { text: "Disconnected", tone: "idle" };
        if (connect.phase === "online") connect = { ...connect, phase: "idle" };
      }
      return {
        ...state,
        snapshot,
        vars,
        tunnel,
        connect,
        mirror: { state: snapshot.mirror_state, detail: state.mirror.detail },
      };
    }
    case "var":
      return { ...state, vars: { ...state.vars, [event.name]: event.value } };
    case "button":
      return { ...state, buttons: { ...state.buttons, [event.name]: { text: event.text, state: event.state } } };
    case "toast": {
      const next = addToast(state, event.level, event.text);
      const { phase, error } = state.connect;
      // The server answers a port it cannot read with a warning toast and
      // nothing else; after "Connection failed" its reason arrives as an
      // error toast. Either way that text is the failure to show.
      if (phase === "requested" && (event.level === "warning" || event.level === "error")) {
        return {
          ...next,
          connect: { ...state.connect, phase: "failed", error: event.text },
          tunnel: { text: "Connection failed", tone: "error" },
        };
      }
      if (phase === "failed" && !error && event.level === "error") {
        return { ...next, connect: { ...state.connect, error: event.text } };
      }
      return next;
    }
    case "log":
      return { ...state, log: appendLog(state.log, event.text) };
    case "tunnel": {
      const tunnel = { text: event.text, tone: event.tone };
      const connect = state.connect;
      if (event.tone === "pending") {
        return {
          ...state,
          tunnel,
          connect: { ...connect, phase: "connecting", startedAt: connect.startedAt ?? Date.now(), error: null },
        };
      }
      if (event.tone === "online") return { ...state, tunnel, connect: { ...connect, phase: "online", error: null } };
      if (event.tone === "error") return { ...state, tunnel, connect: { ...connect, phase: "failed", error: null } };
      // "Disconnected": keep a failure on screen, otherwise back to idle.
      if (connect.phase === "failed") return { ...state, connect };
      return { ...state, tunnel, connect: { ...connect, phase: "idle", error: null } };
    }
    case "mirror_state":
      return { ...state, mirror: { state: event.state, detail: event.detail } };
    case "mirror_restart":
      return { ...state, mirrorRestart: state.mirrorRestart + 1 };
    case "usage": {
      const { type: _type, ...payload } = event;
      const history = { ...state.usage.history };
      if (payload.values) {
        for (const key of Object.keys(history) as Array<keyof typeof history>) {
          history[key] = [...history[key], payload.values[key] ?? null].slice(-USAGE_HISTORY);
        }
      }
      return { ...state, usage: { ...state.usage, latest: payload, history } };
    }
    case "usage_reset":
      return { ...state, usage: { ...state.usage, latest: event.empty, history: emptyHistory() } };
    case "usage_status":
      return { ...state, usage: { ...state.usage, status: { text: event.text, tone: event.tone } } };
    case "guard_status":
      return { ...state, guard: { ...state.guard, text: event.text, tone: event.tone } };
    case "guard_rows":
      return { ...state, guard: { ...state.guard, rows: event.rows } };
    case "download":
      if (state.downloads.some((d) => d.id === event.id)) return state;
      return {
        ...state,
        downloads: [{ id: event.id, name: event.name, size: event.size }, ...state.downloads].slice(0, 20),
      };
    default:
      return state;
  }
}
