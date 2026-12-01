import { useEffect, useState, type ReactNode } from "react";
import type { Command, OperationName, Snapshot, Tone } from "../lib/protocol";
import { Icon } from "./Icon";

type Send = (command: Command) => void;
type RunOp = (name: OperationName) => void;

export function Card({
  title,
  children,
  aside,
  collapsible = false,
  open = true,
  onToggle,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
  collapsible?: boolean;
  open?: boolean;
  onToggle?(open: boolean): void;
}) {
  return (
    <section className="card">
      <header className="card-head">
        {collapsible ? (
          <button className="card-toggle" aria-expanded={open} onClick={() => onToggle?.(!open)}>
            <Icon name={open ? "down" : "right"} size={14} /> {title}
          </button>
        ) : (
          <h2>{title}</h2>
        )}
        {aside}
      </header>
      {open && <div className="card-body">{children}</div>}
    </section>
  );
}

export function Pill({ text, tone }: { text: string; tone: Tone }) {
  return <span className={`pill tone-${tone}`}>{text}</span>;
}

function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="disclosure">
      <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "down" : "right"} size={14} /> {label}
      </button>
      {open && <div className="disclosure-body">{children}</div>}
    </div>
  );
}

// ------------------------------------------------------------ connection --
export function ConnectionCard({
  snapshot,
  tunnel,
  send,
  onAddKey,
}: {
  snapshot: Snapshot | null;
  tunnel: { text: string; tone: Tone };
  send: Send;
  onAddKey(): void;
}) {
  const [port, setPort] = useState("");
  useEffect(() => {
    if (snapshot?.remote_port && !port) setPort(String(snapshot.remote_port));
    // Only when the server first reports a port; typing should not be overwritten.
  }, [snapshot?.remote_port]);

  const connected = Boolean(snapshot?.connected);
  const needsKey = snapshot?.mode === "local" && snapshot.has_key === false;
  const identity = snapshot?.identity;

  return (
    <Card title="Device" aside={<Pill text={tunnel.text} tone={tunnel.tone} />}>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          send({ cmd: "connect", port });
        }}
      >
        <input
          aria-label="ADB port from the CDM website"
          placeholder="Port, e.g. 17002"
          value={port}
          onChange={(event) => setPort(event.target.value)}
          spellCheck={false}
        />
        {connected ? (
          <button type="button" onClick={() => send({ cmd: "disconnect" })}>
            Disconnect
          </button>
        ) : (
          <button className="primary" type="submit" disabled={!port.trim() || needsKey}>
            Connect
          </button>
        )}
      </form>
      {needsKey && (
        <p className="note warning">
          This computer has no cdm.convrse.ai SSH key yet.{" "}
          <button className="link" onClick={onAddKey}>
            Add the key
          </button>
        </p>
      )}
      <p className="route" title="Route">
        {snapshot?.route ?? "Not connected"}
      </p>
      {snapshot && snapshot.devices.length > 1 && (
        <select
          aria-label="Device"
          value={snapshot.device ?? ""}
          onChange={(event) => send({ cmd: "select_device", address: event.target.value || null })}
        >
          {snapshot.devices.map((device) => (
            <option key={device.address} value={device.address}>
              {device.label}
            </option>
          ))}
        </select>
      )}
      {identity && (
        <div className="identity">
          <strong>{identity.label}</strong>
          <span>{identity.details}</span>
        </div>
      )}
      {connected && (
        <button className="link small" onClick={() => send({ cmd: "refresh" })}>
          <Icon name="refresh" size={14} /> Refresh devices
        </button>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- stream --
export function StreamCard({ snapshot, send }: { snapshot: Snapshot | null; send: Send }) {
  const custom = snapshot?.custom;
  const [draft, setDraft] = useState({ max_size: 960, fps: 60, bitrate_mbps: 4 });
  useEffect(() => {
    if (custom) setDraft({ max_size: custom.max_size, fps: custom.fps, bitrate_mbps: custom.bitrate_mbps });
  }, [custom?.max_size, custom?.fps, custom?.bitrate_mbps]);

  if (!snapshot) return null;
  const caps = snapshot.capabilities;
  return (
    <Card title="Stream quality">
      <select
        aria-label="Stream preset"
        value={snapshot.preset}
        onChange={(event) => send({ cmd: "preset", name: event.target.value })}
      >
        {snapshot.presets.map((preset) => (
          <option key={preset.name} value={preset.name}>
            {preset.label}
          </option>
        ))}
      </select>
      {snapshot.preset === "Custom" && custom && (
        <div className="custom-grid">
          <label>
            Resolution
            <select
              value={draft.max_size}
              onChange={(event) => setDraft({ ...draft, max_size: Number(event.target.value) })}
            >
              {custom.resolutions.map((option) => (
                <option key={option.label} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Frame rate
            <select value={draft.fps} onChange={(event) => setDraft({ ...draft, fps: Number(event.target.value) })}>
              {custom.fps_options.map((fps) => (
                <option key={fps} value={fps}>
                  {fps} FPS
                </option>
              ))}
            </select>
          </label>
          <label>
            Bitrate (Mbps)
            <input
              type="number"
              min={0.5}
              max={40}
              step={0.5}
              value={draft.bitrate_mbps}
              onChange={(event) => setDraft({ ...draft, bitrate_mbps: Number(event.target.value) })}
            />
          </label>
          <button onClick={() => send({ cmd: "preset", name: "Custom", custom: draft })}>Apply</button>
        </div>
      )}
      {caps && (
        <p className="note">
          {caps.width && caps.height ? `${caps.width}×${caps.height}` : "Size unknown"}
          {caps.refresh_hz ? ` · ${Math.round(caps.refresh_hz)} Hz` : ""}
          {caps.h264_encoder ? ` · ${caps.h264_encoder}` : ""}
          {caps.probe_error ? ` · ${caps.probe_error}` : ""}
        </p>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- remote --
function KeyButton({ icon, label, onClick, disabled }: { icon: string; label: string; onClick(): void; disabled: boolean }) {
  return (
    <button className="key" title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}

export function RemoteCard({ ready, send, runOp }: { ready: boolean; send: Send; runOp: RunOp }) {
  const key = (code: number) => send({ cmd: "key", code: String(code) });
  const [custom, setCustom] = useState("");
  const off = !ready;
  return (
    <Card title="Remote control">
      <div className="remote">
        <div className="keys">
          <KeyButton icon="back" label="Back" onClick={() => key(4)} disabled={off} />
          <KeyButton icon="home" label="Home" onClick={() => key(3)} disabled={off} />
          <KeyButton icon="recents" label="Recent apps" onClick={() => key(187)} disabled={off} />
          <KeyButton icon="menu" label="Menu" onClick={() => key(82)} disabled={off} />
          <KeyButton icon="ok" label="OK" onClick={() => key(66)} disabled={off} />
          <KeyButton icon="power" label="Power" onClick={() => key(26)} disabled={off} />
          <KeyButton icon="mute" label="Mute" onClick={() => key(164)} disabled={off} />
          <KeyButton icon="screenshot" label="Screenshot" onClick={() => runOp("screenshot")} disabled={off} />
          <KeyButton icon="settings" label="Device settings" onClick={() => runOp("device_settings")} disabled={off} />
        </div>
        <div className="rocker" role="group" aria-label="Volume">
          <button title="Volume up" aria-label="Volume up" onClick={() => key(24)} disabled={off}>
            <Icon name="plus" />
          </button>
          <span className="rocker-glyph">
            <Icon name="sound" size={14} />
          </span>
          <button title="Volume down" aria-label="Volume down" onClick={() => key(25)} disabled={off}>
            <Icon name="minus" />
          </button>
        </div>
      </div>
      <div className="dpad" role="group" aria-label="Direction pad">
        <span />
        <KeyButton icon="up" label="Up" onClick={() => key(19)} disabled={off} />
        <span />
        <KeyButton icon="left" label="Left" onClick={() => key(21)} disabled={off} />
        <KeyButton icon="ok" label="Centre" onClick={() => key(23)} disabled={off} />
        <KeyButton icon="right" label="Right" onClick={() => key(22)} disabled={off} />
        <span />
        <KeyButton icon="down" label="Down" onClick={() => key(20)} disabled={off} />
        <span />
      </div>
      <div className="grid3">
        <KeyButton icon="previous" label="Previous" onClick={() => key(88)} disabled={off} />
        <KeyButton icon="play" label="Play / pause" onClick={() => key(85)} disabled={off} />
        <KeyButton icon="next" label="Next" onClick={() => key(87)} disabled={off} />
      </div>
      <Disclosure label="More controls">
        <div className="grid2">
          <button onClick={() => key(224)} disabled={off}>
            <Icon name="wake" /> Wake
          </button>
          <button onClick={() => key(223)} disabled={off}>
            <Icon name="sleep" /> Sleep
          </button>
        </div>
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            send({ cmd: "key", code: custom.trim() });
          }}
        >
          <input
            aria-label="Key code"
            placeholder="Key code"
            inputMode="numeric"
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
          />
          <button type="submit" disabled={off || !custom.trim()}>
            Send key code
          </button>
        </form>
      </Disclosure>
    </Card>
  );
}

// -------------------------------------------------------------- recovery --
export function RecoveryCard({ ready, currentApp, runOp }: { ready: boolean; currentApp: string; runOp: RunOp }) {
  const off = !ready;
  return (
    <Card title="App recovery">
      <p className="note mono">{currentApp || "Foreground package: —"}</p>
      <div className="grid2">
        <button onClick={() => runOp("restart_app")} disabled={off}>
          Restart app
        </button>
        <button onClick={() => runOp("force_stop")} disabled={off}>
          Force stop
        </button>
        <button onClick={() => runOp("clear_cache")} disabled={off}>
          Clear cache
        </button>
        <button onClick={() => runOp("export_logs")} disabled={off}>
          Export logs
        </button>
      </div>
      <Disclosure label="More recovery">
        <div className="grid2">
          <button onClick={() => runOp("close_background")} disabled={off}>
            Close background
          </button>
          <button className="danger" onClick={() => runOp("clear_data")} disabled={off}>
            Clear data…
          </button>
        </div>
      </Disclosure>
    </Card>
  );
}

// ----------------------------------------------------------------- tools --
export function ToolsCard({
  ready,
  runOp,
  onInstall,
  upload,
  capture,
  sessionStatus,
  sessionDetail,
  showLaunchClaude,
}: {
  ready: boolean;
  runOp: RunOp;
  onInstall(files: FileList): void;
  upload: { name: string; percent: number } | null;
  capture: { text: string; running: boolean };
  sessionStatus: string;
  sessionDetail: string;
  showLaunchClaude: boolean;
}) {
  const off = !ready;
  return (
    <Card title="Tools">
      <div className="grid2">
        <label className={`button${off || upload ? " disabled" : ""}`}>
          Install APK…
          <input
            type="file"
            accept=".apk,application/vnd.android.package-archive"
            multiple
            hidden
            disabled={off || Boolean(upload)}
            onChange={(event) => {
              if (event.target.files?.length) onInstall(event.target.files);
              event.target.value = "";
            }}
          />
        </label>
        <button onClick={() => runOp("open_cleanup")} disabled={off}>
          Open CleanUp
        </button>
        <button onClick={() => runOp("open_store")} disabled={off}>
          Open Store
        </button>
        {showLaunchClaude && (
          <button onClick={() => runOp("launch_claude")} disabled={off}>
            Launch Claude
          </button>
        )}
      </div>
      {upload && (
        <div className="progress" aria-label={`Uploading ${upload.name}`}>
          <div className="progress-bar" style={{ width: `${upload.percent}%` }} />
          <span>
            {upload.percent < 100 ? `Uploading ${upload.name} · ${upload.percent}%` : `Installing ${upload.name}…`}
          </span>
        </div>
      )}
      <div className="session">
        <button
          className={capture.running ? "danger" : ""}
          onClick={() => runOp("diagnostic_session")}
          disabled={off && !capture.running}
        >
          {capture.text}
        </button>
        <div>
          <strong>{sessionStatus}</strong>
          {sessionDetail && <span className="note">{sessionDetail}</span>}
        </div>
      </div>
    </Card>
  );
}

// ----------------------------------------------------------------- guard --
export function GuardCard({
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
    <Card title="Display processing" aside={guard.text ? <Pill text={guard.text} tone={guard.tone} /> : undefined}>
      <label className="switch">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => send({ cmd: "display_protection", enabled: event.target.checked })}
        />
        <span>Display protection</span>
        <small>Keeps the box's AI picture processing off while connected (checked every 15 s).</small>
      </label>
      {guard.rows.length > 0 && (
        <dl className="guard-rows">
          {guard.rows.map((row) => (
            <div key={row.name}>
              <dt>{row.name}</dt>
              <dd className={`tone-${row.tone}`}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="grid2">
        <button onClick={() => send({ cmd: "guard_verify" })} disabled={!ready}>
          Verify now
        </button>
        <button onClick={() => send({ cmd: "guard_off" })} disabled={!ready}>
          Turn processing off
        </button>
      </div>
    </Card>
  );
}
