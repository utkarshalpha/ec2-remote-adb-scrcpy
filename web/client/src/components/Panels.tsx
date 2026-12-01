import { useEffect, useState, type ReactNode } from "react";
import type { Command, OperationName, Snapshot, Tone } from "../lib/protocol";
import type { Download } from "../lib/store";
import { sessionCountdown } from "../lib/view";
import { Icon, Spinner } from "./Icon";

type Send = (command: Command) => void;
type RunOp = (name: OperationName) => void;

// ---------------------------------------------------------------- shared --
export function StatusPill({ text, tone, busy = false }: { text: string; tone: Tone; busy?: boolean }) {
  return (
    <span className={`pill tone-${tone}`}>
      {busy ? <Spinner size={12} /> : <span className="dot" aria-hidden="true" />}
      <span className="pill-text">{text}</span>
    </span>
  );
}

export function Group({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="group">
      <header className="group-head">
        <h3>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** A button with a symbol and a short label, the Mac "push button" shape. */
function Action({
  icon,
  label,
  onClick,
  disabled,
  tone,
}: {
  icon: string;
  label: string;
  onClick(): void;
  disabled?: boolean;
  tone?: "danger";
}) {
  return (
    <button className={`action${tone ? ` ${tone}` : ""}`} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={16} />
      <span>{label}</span>
    </button>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="notice">
      <Icon name="info" size={14} />
      <span>{children}</span>
    </p>
  );
}

// ---------------------------------------------------------------- remote --
function RoundKey({
  icon,
  label,
  onClick,
  disabled,
  tone,
}: {
  icon: string;
  label: string;
  onClick(): void;
  disabled: boolean;
  tone?: "power";
}) {
  return (
    <button className={`round-key${tone ? ` ${tone}` : ""}`} title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={18} />
    </button>
  );
}

const PAD_KEYS: Record<string, number> = { ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22 };

/**
 * The signature: a clickpad like a TV remote's. Four wedges around a round
 * OK key; each wedge is a whole button, clipped to its quarter of the ring.
 */
function ClickPad({ press, disabled }: { press(code: number): void; disabled: boolean }) {
  const wedge = (dir: "up" | "right" | "down" | "left", code: number, label: string) => (
    <button className={`wedge wedge-${dir}`} aria-label={label} title={label} onClick={() => press(code)} disabled={disabled}>
      <Icon name={dir} size={18} />
    </button>
  );
  return (
    <div
      className="clickpad"
      role="group"
      aria-label="Direction pad. Arrow keys move, Enter is OK."
      onKeyDown={(event) => {
        // With focus anywhere on the pad, the keyboard's arrows drive it too.
        const code = PAD_KEYS[event.key];
        if (code && !disabled) {
          event.preventDefault();
          press(code);
        }
      }}
    >
      {wedge("up", 19, "Up")}
      {wedge("right", 22, "Right")}
      {wedge("down", 20, "Down")}
      {wedge("left", 21, "Left")}
      <button className="ok" aria-label="OK (centre)" title="OK (centre)" onClick={() => press(23)} disabled={disabled}>
        OK
      </button>
    </div>
  );
}

export function RemotePanel({ ready, send, runOp }: { ready: boolean; send: Send; runOp: RunOp }) {
  const key = (code: number) => send({ cmd: "key", code: String(code) });
  const [custom, setCustom] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const off = !ready;
  return (
    <div className="remote">
      <div className="remote-body">
        <div className="remote-top">
          <RoundKey icon="power" label="Power" onClick={() => key(26)} disabled={off} tone="power" />
          <span className="remote-led" aria-hidden="true" data-on={ready || undefined} />
          <RoundKey icon="settings" label="Device settings" onClick={() => runOp("device_settings")} disabled={off} />
        </div>

        <ClickPad press={key} disabled={off} />

        <div className="remote-row">
          <RoundKey icon="back" label="Back" onClick={() => key(4)} disabled={off} />
          <RoundKey icon="home" label="Home" onClick={() => key(3)} disabled={off} />
          <RoundKey icon="recents" label="Recent apps" onClick={() => key(187)} disabled={off} />
          <RoundKey icon="menu" label="Menu" onClick={() => key(82)} disabled={off} />
        </div>

        <div className="remote-lower">
          <div className="rocker" role="group" aria-label="Volume">
            <button title="Volume up" aria-label="Volume up" onClick={() => key(24)} disabled={off}>
              <Icon name="plus" size={16} />
            </button>
            <span className="rocker-label" aria-hidden="true">
              VOL
            </span>
            <button title="Volume down" aria-label="Volume down" onClick={() => key(25)} disabled={off}>
              <Icon name="minus" size={16} />
            </button>
          </div>
          <div className="key-grid">
            <RoundKey icon="previous" label="Previous" onClick={() => key(88)} disabled={off} />
            <RoundKey icon="play" label="Play / pause" onClick={() => key(85)} disabled={off} />
            <RoundKey icon="next" label="Next" onClick={() => key(87)} disabled={off} />
            <RoundKey icon="mute" label="Mute" onClick={() => key(164)} disabled={off} />
            <RoundKey icon="wake" label="Wake" onClick={() => key(224)} disabled={off} />
            <RoundKey icon="sleep" label="Sleep" onClick={() => key(223)} disabled={off} />
            <RoundKey icon="screenshot" label="Screenshot" onClick={() => runOp("screenshot")} disabled={off} />
            <RoundKey icon="enter" label="Enter" onClick={() => key(66)} disabled={off} />
            <button
              className={`round-key text-key${codeOpen ? " is-on" : ""}`}
              title="Send a key code"
              aria-label="Send a key code"
              aria-expanded={codeOpen}
              onClick={() => setCodeOpen(!codeOpen)}
              disabled={off}
            >
              #
            </button>
          </div>
        </div>

        {codeOpen && (
          <form
            className="field-row keycode"
            onSubmit={(event) => {
              event.preventDefault();
              send({ cmd: "key", code: custom.trim() });
            }}
          >
            <input
              aria-label="Android key code"
              placeholder="Key code, e.g. 66"
              inputMode="numeric"
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
              autoFocus
            />
            <button type="submit" className="primary" disabled={off || !custom.trim()}>
              Send
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- device --
export function DeviceCard({ snapshot, onRefresh }: { snapshot: Snapshot; onRefresh(): void }) {
  const identity = snapshot.identity;
  const caps = snapshot.capabilities;
  const label = identity?.label ?? snapshot.devices.find((d) => d.address === snapshot.device)?.label ?? snapshot.device ?? "";
  const facts = [
    caps?.width && caps?.height ? `${caps.width}×${caps.height}` : null,
    caps?.refresh_hz ? `${Math.round(caps.refresh_hz)} Hz` : null,
    caps?.h264_encoder ?? null,
  ].filter(Boolean) as string[];
  return (
    <div className="device-card">
      <span className="device-icon" aria-hidden="true">
        <Icon name="tv" size={20} />
      </span>
      <div className="device-text">
        <strong title={label}>{label}</strong>
        {identity?.details && <span title={identity.details}>{identity.details}</span>}
        {facts.length > 0 && (
          <span className="chips">
            {facts.map((fact) => (
              <span key={fact} className="chip">
                {fact}
              </span>
            ))}
          </span>
        )}
      </div>
      <button
        className="icon-button small device-refresh"
        title="Read the device again (after it restarts or drops off)"
        aria-label="Refresh the device"
        onClick={onRefresh}
      >
        <Icon name="refresh" size={14} />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ apps --
export function AppsPanel({ ready, currentApp, runOp }: { ready: boolean; currentApp: string; runOp: RunOp }) {
  const off = !ready;
  return (
    <div className="stack">
      <Group title="On screen">
        <p className="package" title="Foreground package">
          <Icon name="apps" size={14} />
          <span>{currentApp || "Foreground package: —"}</span>
        </p>
      </Group>
      <Group title="Recover">
        <div className="action-grid">
          <Action icon="restart" label="Restart app" onClick={() => runOp("restart_app")} disabled={off} />
          <Action icon="hand" label="Force stop" onClick={() => runOp("force_stop")} disabled={off} />
          <Action icon="sparkle" label="Clear cache" onClick={() => runOp("clear_cache")} disabled={off} />
          <Action icon="doc" label="Export logs" onClick={() => runOp("export_logs")} disabled={off} />
        </div>
      </Group>
      <Group title="Needs confirmation">
        <div className="action-grid">
          <Action icon="close" label="Close background…" onClick={() => runOp("close_background")} disabled={off} />
          <Action icon="trash" label="Clear data…" onClick={() => runOp("clear_data")} disabled={off} tone="danger" />
        </div>
      </Group>
    </div>
  );
}

// ----------------------------------------------------------------- tools --
function sizeText(size?: number) {
  if (size == null) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function ToolsPanel({
  ready,
  runOp,
  onInstall,
  upload,
  capture,
  sessionStatus,
  sessionDetail,
  showLaunchClaude,
  downloads,
}: {
  ready: boolean;
  runOp: RunOp;
  onInstall(files: FileList): void;
  upload: { name: string; percent: number } | null;
  capture: { text: string; running: boolean };
  sessionStatus: string;
  sessionDetail: string;
  showLaunchClaude: boolean;
  downloads: Download[];
}) {
  const off = !ready;
  const uploadOff = off || Boolean(upload);
  const countdown = sessionCountdown(sessionStatus);
  return (
    <div className="stack">
      <Group title="Install">
        <label className={`action drop${uploadOff ? " is-disabled" : ""}`}>
          <Icon name="install" size={16} />
          <span>Install APK…</span>
          <input
            type="file"
            accept=".apk,application/vnd.android.package-archive"
            multiple
            className="visually-hidden"
            disabled={uploadOff}
            onChange={(event) => {
              if (event.target.files?.length) onInstall(event.target.files);
              event.target.value = "";
            }}
          />
        </label>
        {upload && (
          <div className="progress" role="progressbar" aria-label={`Uploading ${upload.name}`} aria-valuenow={upload.percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${upload.percent}%` }} />
            </div>
            <span>
              {upload.percent < 100 ? `Uploading ${upload.name} · ${upload.percent}%` : `Installing ${upload.name}…`}
            </span>
          </div>
        )}
      </Group>
      <Group title="Open on the device">
        <div className="action-grid">
          <Action icon="sparkle" label="CleanUp" onClick={() => runOp("open_cleanup")} disabled={off} />
          <Action icon="bag" label="Store" onClick={() => runOp("open_store")} disabled={off} />
        </div>
      </Group>
      {showLaunchClaude && (
        <Group title="On this computer">
          <div className="action-grid">
            <Action icon="terminal" label="Launch Claude" onClick={() => runOp("launch_claude")} disabled={off} />
          </div>
        </Group>
      )}
      <Group title="Diagnostic session">
        <div className="session">
          <button
            className={`action${capture.running ? " danger" : ""}`}
            onClick={() => runOp("diagnostic_session")}
            disabled={off && !capture.running}
          >
            <Icon name={capture.running ? "stop" : "record"} size={16} />
            <span>{capture.text}</span>
          </button>
          <div className="session-text">
            {capture.running && countdown ? (
              <span className="countdown" aria-label={`${countdown} left`}>
                {countdown}
                <small>left</small>
              </span>
            ) : (
              <span className="session-status">{sessionStatus}</span>
            )}
            {sessionDetail && <span className="session-detail">{sessionDetail}</span>}
          </div>
        </div>
      </Group>
      {downloads.length > 0 && (
        <Group title="Files from the device">
          <ul className="downloads">
            {downloads.map((file) => (
              <li key={file.id}>
                <a href={`/api/download/${encodeURIComponent(file.id)}/${encodeURIComponent(file.name)}`} download>
                  <Icon name="download" size={14} />
                  <span>{file.name}</span>
                </a>
                <span className="secondary">{sizeText(file.size)}</span>
              </li>
            ))}
          </ul>
        </Group>
      )}
    </div>
  );
}

// ----------------------------------------------------------------- guard --
export function Switch({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  description?: string;
}) {
  return (
    <label className="switch-row">
      <span className="switch-text">
        <span>{label}</span>
        {description && <small>{description}</small>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function DisplayPanel({
  ready,
  enabled,
  guard,
  send,
}: {
  ready: boolean;
  enabled: boolean;
  guard: { text: string; tone: Tone; rows: Array<{ name: string; value: string; tone: Tone }> };
  send: Send;
}) {
  return (
    <div className="stack">
      <Group title="Display protection" aside={guard.text ? <StatusPill text={guard.text} tone={guard.tone} /> : undefined}>
        <Switch
          checked={enabled}
          onChange={(checked) => send({ cmd: "display_protection", enabled: checked })}
          label="Keep AI picture processing off"
          description="Checked every 15 s while a device is connected."
        />
      </Group>
      <Group title="Processing on this device">
        {guard.rows.length > 0 ? (
          <dl className="status-rows">
            {guard.rows.map((row) => (
              <div key={row.name}>
                <dt>{row.name}</dt>
                <dd className={`tone-${row.tone}`}>
                  <span className="dot" aria-hidden="true" />
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <Notice>{ready ? "Verify to read the device's picture settings." : "Connect a device to read its picture settings."}</Notice>
        )}
        <div className="action-grid">
          <Action icon="check" label="Verify now" onClick={() => send({ cmd: "guard_verify" })} disabled={!ready} />
          <Action icon="shield" label="Turn processing off" onClick={() => send({ cmd: "guard_off" })} disabled={!ready} />
        </div>
      </Group>
    </div>
  );
}

// ---------------------------------------------------------------- stream --
export function CustomStream({ snapshot, send, onDone }: { snapshot: Snapshot; send: Send; onDone(): void }) {
  const custom = snapshot.custom;
  const [draft, setDraft] = useState({ max_size: custom.max_size, fps: custom.fps, bitrate_mbps: custom.bitrate_mbps });
  useEffect(() => {
    setDraft({ max_size: custom.max_size, fps: custom.fps, bitrate_mbps: custom.bitrate_mbps });
  }, [custom.max_size, custom.fps, custom.bitrate_mbps]);
  const caps = snapshot.capabilities;
  return (
    <form
      className="custom-stream"
      onSubmit={(event) => {
        event.preventDefault();
        send({ cmd: "preset", name: "Custom", custom: draft });
        onDone();
      }}
    >
      <h3>Custom stream</h3>
      <label>
        <span>Resolution</span>
        <select value={draft.max_size} onChange={(event) => setDraft({ ...draft, max_size: Number(event.target.value) })}>
          {custom.resolutions.map((option) => (
            <option key={option.label} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Frame rate</span>
        <select value={draft.fps} onChange={(event) => setDraft({ ...draft, fps: Number(event.target.value) })}>
          {custom.fps_options.map((fps) => (
            <option key={fps} value={fps}>
              {fps} FPS
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Bitrate (Mbps)</span>
        <input
          type="number"
          min={0.5}
          max={40}
          step={0.5}
          value={draft.bitrate_mbps}
          onChange={(event) => setDraft({ ...draft, bitrate_mbps: Number(event.target.value) })}
        />
      </label>
      {caps && (
        <p className="secondary">
          {caps.width && caps.height ? `${caps.width}×${caps.height}` : "Size unknown"}
          {caps.refresh_hz ? ` · ${Math.round(caps.refresh_hz)} Hz` : ""}
          {caps.h264_encoder ? ` · ${caps.h264_encoder}` : ""}
          {caps.probe_error ? ` · ${caps.probe_error}` : ""}
        </p>
      )}
      <div className="sheet-buttons">
        <button type="button" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="primary">
          Apply
        </button>
      </div>
    </form>
  );
}
