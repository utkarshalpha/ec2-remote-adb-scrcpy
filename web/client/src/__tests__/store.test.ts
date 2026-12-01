import { describe, expect, it } from "vitest";
import type { ServerEvent, Snapshot } from "../lib/protocol";
import { initialState, isConnecting, parsePort, reducer, type Action, type State } from "../lib/store";

// A snapshot shaped exactly as OperatorSession.snapshot() sends it.
function snapshot(overrides: Partial<Snapshot> = {}): ServerEvent {
  return {
    type: "state",
    mode: "local",
    operator: "operator",
    remote_port: null,
    local_port: null,
    connected: false,
    route: "Not connected",
    device: null,
    identity: null,
    devices: [],
    preset: "Balanced",
    presets: [{ name: "Balanced", label: "Balanced · 960 × 540 · 25 FPS · 1.5 Mbps · H.264" }],
    custom: { max_size: 960, fps: 60, bitrate_mbps: 4, resolutions: [], fps_options: [] },
    capabilities: null,
    mirror_state: "stopped",
    display_protection: false,
    has_key: true,
    capture_running: false,
    status: "Ready",
    current_app: "",
    session_status: "No diagnostic session",
    session_detail: "",
    ...overrides,
  };
}

const connectedSnapshot = snapshot({
  remote_port: 17000,
  local_port: 50123,
  connected: true,
  route: "Gateway ADB  →  cdm.convrse.ai:17000",
  device: "127.0.0.1:17000",
  devices: [{ address: "127.0.0.1:17000", label: "SN2026020201140" }],
  mirror_state: "ready",
  status: "Connected",
});

function run(actions: Array<Action | ServerEvent>, start: State = initialState): State {
  return actions.reduce<State>(
    (state, item) => reducer(state, isServerEvent(item) ? { type: "server", event: item } : item),
    start,
  );
}

// Anything else in these lists is a page action (connect-request and so on).
const SERVER_TYPES = new Set(["state", "tunnel", "toast", "log", "var", "button", "mirror_state"]);
function isServerEvent(item: Action | ServerEvent): item is ServerEvent {
  return SERVER_TYPES.has(item.type);
}

describe("connecting to a port", () => {
  it("follows the server's real event order for a successful connect to 17000", () => {
    const state = run([
      snapshot(),
      { type: "connection", connection: "open" },
      { type: "connect-request", port: "17000", at: 1000 },
      { type: "tunnel", text: "Connecting…", tone: "pending" },
      { type: "log", text: "[SSH] ssh -N -L …" },
      {
        type: "toast",
        level: "warning",
        text: "SN2026020201140 is already open by operator. You are both on the same screen — check before acting.",
      },
      { type: "log", text: "[Lease] SN2026020201140 is also open by operator." },
      connectedSnapshot,
      { type: "tunnel", text: "Live on 17000", tone: "online" },
      connectedSnapshot,
    ]);
    expect(state.connect.phase).toBe("online");
    expect(state.connect.error).toBeNull();
    expect(state.tunnel).toEqual({ text: "Live on 17000", tone: "online" });
    expect(state.snapshot?.connected).toBe(true);
    expect(state.snapshot?.device).toBe("127.0.0.1:17000");
    expect(isConnecting(state)).toBe(false);
  });

  it("shows progress from the click until the server answers", () => {
    const requested = run([snapshot(), { type: "connect-request", port: "17000", at: 1000 }]);
    expect(requested.connect.phase).toBe("requested");
    expect(requested.tunnel.tone).toBe("pending");
    expect(isConnecting(requested)).toBe(true);

    // The lease warning arrives mid-connect and is not a failure.
    const midway = run(
      [
        { type: "tunnel", text: "Connecting…", tone: "pending" },
        snapshot(),
        { type: "toast", level: "warning", text: "Already open by someone else." },
        connectedSnapshot,
      ],
      requested,
    );
    expect(midway.connect.phase).toBe("connecting");
    expect(midway.tunnel.text).toBe("Connecting…");
  });

  it("keeps a failed connect and the server's reason on screen", () => {
    const reason =
      "No device answered on that port. The lease may have expired — open a fresh tunnel on the CDM website and use the port it shows now.";
    const state = run([
      snapshot(),
      { type: "connect-request", port: "17999", at: 1000 },
      { type: "tunnel", text: "Connecting…", tone: "pending" },
      { type: "log", text: `[Connect] ${reason}` },
      { type: "tunnel", text: "Connection failed", tone: "error" },
      { type: "toast", level: "error", text: reason },
      // disconnect(quiet=True) then pushes a not-connected snapshot.
      snapshot({ remote_port: 17999 }),
    ]);
    expect(state.connect.phase).toBe("failed");
    expect(state.connect.error).toBe(reason);
    expect(state.tunnel).toEqual({ text: "Connection failed", tone: "error" });
  });

  it("treats the server's reply to an unreadable port as a failure", () => {
    const text = "Enter the ADB port the CDM website shows, for example 17002.";
    const state = run([snapshot(), { type: "connect-request", port: "abc", at: 1 }, { type: "toast", level: "warning", text }]);
    expect(state.connect.phase).toBe("failed");
    expect(state.connect.error).toBe(text);
  });

  it("returns to idle on disconnect", () => {
    const state = run([
      connectedSnapshot,
      { type: "tunnel", text: "Live on 17000", tone: "online" },
      { type: "disconnect-request" },
      { type: "tunnel", text: "Disconnected", tone: "idle" },
      snapshot({ remote_port: 17000 }),
    ]);
    expect(state.connect.phase).toBe("idle");
    expect(state.tunnel).toEqual({ text: "Disconnected", tone: "idle" });
  });

  it("shows a session that was already connected before the page loaded", () => {
    const state = run([connectedSnapshot]);
    expect(state.connect.phase).toBe("online");
    expect(state.tunnel.tone).toBe("online");
  });
});

describe("parsePort", () => {
  it("reads the port the way cdc_connection.parse_endpoint does", () => {
    expect(parsePort("17000")).toBe(17000);
    expect(parsePort(" cdm.convrse.ai:17002 ")).toBe(17002);
    expect(parsePort("ssh -L 5555:localhost:17003 ubuntu@cdm.convrse.ai")).toBe(17003);
    expect(parsePort("port 17004 please")).toBe(17004);
    expect(parsePort("")).toBeNull();
    expect(parsePort("abc")).toBeNull();
    expect(parsePort("99999")).toBeNull();
  });
});

describe("usage sampling status", () => {
  it("shows Starting while asked, the server's Live once it samples, and Paused once stopped", () => {
    const asked = reducer(initialState, { type: "usage-wanted", on: true });
    expect(asked.usage.status).toEqual({ text: "Starting…", tone: "pending" });
    const live = reducer(asked, { type: "server", event: { type: "usage_status", text: "Live · 2 s", tone: "online" } });
    expect(live.usage.status.text).toBe("Live · 2 s");
    // Asking again while it already samples keeps the server's word.
    expect(reducer(live, { type: "usage-wanted", on: true }).usage.status.text).toBe("Live · 2 s");
    expect(reducer(live, { type: "usage-wanted", on: false }).usage.status).toEqual({ text: "Paused", tone: "idle" });
  });
});
