// Messages on /ws/events, as web/server.py and web/session.py send and accept them.

export type Tone = "idle" | "pending" | "online" | "error" | "warning" | string;

export interface Identity {
  serial: string;
  model: string;
  name: string;
  android: string;
  project: string;
  label: string;
  details: string;
}

export interface Capabilities {
  width: number | null;
  height: number | null;
  refresh_hz: number | null;
  sdk: number | null;
  h264_encoder: string | null;
  probe_error: string | null;
}

export interface CustomSettings {
  max_size: number;
  fps: number;
  bitrate_mbps: number;
  resolutions: Array<{ label: string; value: number }>;
  fps_options: number[];
}

export interface Snapshot {
  mode: "local" | "gateway";
  /** How people get in: a shared password, a private link, or nothing (local). */
  auth?: "password" | "link" | "none";
  operator: string | null;
  remote_port: number | null;
  local_port: number | null;
  connected: boolean;
  route: string;
  device: string | null;
  identity: Identity | null;
  devices: Array<{ address: string; label: string }>;
  preset: string;
  presets: Array<{ name: string; label: string }>;
  custom: CustomSettings;
  capabilities: Capabilities | null;
  mirror_state: string;
  display_protection: boolean;
  has_key: boolean | null;
  capture_running: boolean;
  status: string;
  current_app: string;
  session_status: string;
  session_detail: string;
}

export type UsageKey = "cpu" | "gpu" | "memory" | "storage" | "network";
export const USAGE_KEYS: UsageKey[] = ["cpu", "gpu", "memory", "storage", "network"];

export interface DetailView {
  big: string;
  subtitle: string;
  top_left: string;
  top_right: string;
  stats: Array<[string, string]>;
  message: string;
  capacity: number | null;
  legend: Array<[string, "metric" | "track" | "dashed"]>;
  cores: number[] | null;
  two_series: boolean;
  maximum: number;
}

export interface UsagePayload {
  values: Record<UsageKey | "network_tx", number | null> | null;
  rows: Record<UsageKey, string>;
  views: Record<UsageKey, DetailView>;
  network_scale: number;
  serial: string;
}

export type ServerEvent =
  | ({ type: "state" } & Snapshot)
  | { type: "var"; name: string; value: string }
  | { type: "button"; name: string; text: string; state: string }
  | { type: "toast"; level: "info" | "warning" | "error" | string; text: string }
  | { type: "log"; text: string }
  | { type: "tunnel"; text: string; tone: Tone }
  | { type: "mirror_state"; state: string; detail: string }
  | { type: "mirror_restart" }
  | ({ type: "usage" } & UsagePayload)
  | { type: "usage_reset"; empty: UsagePayload }
  | { type: "usage_status"; text: string; tone: Tone }
  | { type: "guard_status"; text: string; tone: Tone }
  | { type: "guard_rows"; rows: Array<{ name: string; value: string; tone: Tone }> }
  | { type: "download"; id: string; name: string; size?: number };

export type Command =
  | { cmd: "connect"; port: string }
  | { cmd: "disconnect" }
  | { cmd: "refresh" }
  | { cmd: "select_device"; address: string | null }
  | { cmd: "preset"; name: string; custom?: { max_size: number; fps: number; bitrate_mbps: number } }
  | { cmd: "display_protection"; enabled: boolean }
  | { cmd: "guard_off" }
  | { cmd: "guard_verify" }
  | { cmd: "usage"; on: boolean }
  | { cmd: "key"; code: string }
  | { cmd: "op"; name: OperationName; confirmed?: boolean }
  | { cmd: "state" };

// server.py OPERATIONS. The ones marked confirm are ignored unless confirmed.
export type OperationName =
  | "screenshot"
  | "device_settings"
  | "restart_app"
  | "force_stop"
  | "clear_cache"
  | "close_background"
  | "export_logs"
  | "clear_data"
  | "open_cleanup"
  | "open_store"
  | "diagnostic_session"
  | "launch_claude";

export const CONFIRM_OPERATIONS: Partial<Record<OperationName, { title: string; text: string; action: string }>> = {
  close_background: {
    title: "Close background apps?",
    text: "Every app except the one on screen, the launcher and system services is stopped.",
    action: "Close apps",
  },
  clear_data: {
    title: "Clear app data?",
    text: "The app on screen loses everything it stored: sign-ins, settings and downloaded content. This cannot be undone.",
    action: "Clear data",
  },
};

export interface ServerInfo {
  version: string;
  mode: "local" | "gateway";
  /** How people get in: a shared password, a private link, or nothing (local). */
  auth?: "password" | "link" | "none";
  operator: string | null;
  gateway: string;
  adb: string;
  local_only: string[];
}

// Control messages on /ws/mirror, as OperatorSession.control() reads them.
export const MOTION_DOWN = 0;
export const MOTION_UP = 1;
export const MOTION_MOVE = 2;
export const KEY_DOWN = 0;
export const KEY_UP = 1;

export type ControlMessage =
  | { t: "touch"; a: number; x: number; y: number; w: number; h: number; mouse: boolean }
  | { t: "scroll"; x: number; y: number; w: number; h: number; dx: number; dy: number }
  | { t: "key"; a: number; code: number; repeat: number; meta: number }
  | { t: "text"; s: string }
  | { t: "back"; a: number }
  | { t: "clipboard"; s: string; paste: boolean }
  | { t: "rotate" }
  | { t: "reset_video" }
  | { t: "stop" };
