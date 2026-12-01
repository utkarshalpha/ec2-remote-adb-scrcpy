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

export interface State {
  connection: Connection;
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

export const initialState: State = {
  connection: "connecting",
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
  | { type: "toast"; level: string; text: string }
  | { type: "dismiss-toast"; id: number }
  | { type: "clear-log" }
  | { type: "local-log"; text: string };

let toastId = 0;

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
      return { ...state, connection: action.connection };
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
      const tunnel = snapshot.connected
        ? state.tunnel.tone === "idle" || state.tunnel.tone === "error"
          ? { text: "Connected", tone: "online" }
          : state.tunnel
        : state.tunnel.tone === "pending"
          ? state.tunnel
          : { text: "Disconnected", tone: "idle" };
      return {
        ...state,
        snapshot,
        vars,
        tunnel,
        mirror: { state: snapshot.mirror_state, detail: state.mirror.detail },
      };
    }
    case "var":
      return { ...state, vars: { ...state.vars, [event.name]: event.value } };
    case "button":
      return { ...state, buttons: { ...state.buttons, [event.name]: { text: event.text, state: event.state } } };
    case "toast":
      return addToast(state, event.level, event.text);
    case "log":
      return { ...state, log: appendLog(state.log, event.text) };
    case "tunnel":
      return { ...state, tunnel: { text: event.text, tone: event.tone } };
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
