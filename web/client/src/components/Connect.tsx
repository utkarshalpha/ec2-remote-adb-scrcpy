import { useEffect, useState } from "react";
import type { ConnectAttempt } from "../lib/store";
import { Icon, Spinner } from "./Icon";

/** Seconds since ``since``, ticking once a second while ``active``. */
export function useElapsed(since: number | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return since && active ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

interface FormProps {
  port: string;
  onPort(port: string): void;
  connected: boolean;
  connecting: boolean;
  blocked: boolean;
  onConnect(): void;
  onDisconnect(): void;
  size?: "regular" | "large";
}

/** Port field plus Connect / Disconnect; the toolbar and the empty state share it. */
export function ConnectForm({ port, onPort, connected, connecting, blocked, onConnect, onDisconnect, size = "regular" }: FormProps) {
  const id = size === "large" ? "port-large" : "port-toolbar";
  return (
    <form
      className={`connect-form ${size}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!connected && !connecting) onConnect();
      }}
    >
      <label htmlFor={id} className="visually-hidden">
        ADB port from the CDM website
      </label>
      <span className="port-field">
        <span className="port-prefix" aria-hidden="true">
          Port
        </span>
        <input
          id={id}
          placeholder="17002"
          value={port}
          onChange={(event) => onPort(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          inputMode="numeric"
          readOnly={connected || connecting}
          aria-describedby={size === "large" ? "connect-help" : undefined}
        />
      </span>
      {connected ? (
        <button type="button" className="secondary-action" onClick={onDisconnect}>
          <Icon name="unplug" size={16} />
          Disconnect
        </button>
      ) : (
        <button className="primary" type="submit" disabled={connecting || blocked || !port.trim()} aria-busy={connecting}>
          {connecting ? <Spinner size={size === "large" ? 16 : 14} /> : <Icon name="plug" size={16} />}
          {connecting ? "Connecting…" : "Connect"}
        </button>
      )}
    </form>
  );
}

/** The stage before a device answers: one clear next step. */
export function EmptyState({
  form,
  attempt,
  elapsed,
  progressLine,
  needsKey,
  onAddKey,
  consoleOnline,
  tunnelUp,
}: {
  form: FormProps;
  tunnelUp: boolean;
  attempt: ConnectAttempt;
  elapsed: number;
  progressLine: string;
  needsKey: boolean;
  onAddKey(): void;
  consoleOnline: boolean;
}) {
  const connecting = attempt.phase === "requested" || attempt.phase === "connecting" || form.connecting;
  const failed = attempt.phase === "failed";
  const shownPort = attempt.port.trim() || form.port.trim();
  return (
    <section className="empty glass" aria-labelledby="empty-title" aria-live="polite">
      <div className={`empty-mark${connecting ? " is-busy" : failed ? " is-failed" : ""}`} aria-hidden="true">
        <Icon name={failed ? "unplug" : "tv"} size={30} />
      </div>
      <h1 id="empty-title">{connecting ? "Connecting…" : failed ? "Couldn't connect" : "Connect a device"}</h1>
      <p id="connect-help" className="empty-lead">
        {connecting
          ? `Opening the tunnel to port ${shownPort} on cdm.convrse.ai. This usually takes 5 to 20 seconds.`
          : "Enter the ADB port the CDM website shows for this box, then connect."}
      </p>
      <ConnectForm {...form} size="large" />
      {connecting && (
        <div className="progress-line" role="status">
          <Spinner size={14} />
          <span className="progress-text">{progressLine || "Waiting for the console…"}</span>
          <span className="elapsed">{elapsed} s</span>
          {tunnelUp && (
            // The tunnel is open but no device has answered on it yet.
            <button className="link" onClick={form.onDisconnect}>
              Disconnect
            </button>
          )}
        </div>
      )}
      {failed && (
        <p className="inline-error" role="alert">
          <Icon name="error" size={16} />
          <span>{attempt.error ?? "The connection failed. Check the command log for details."}</span>
        </p>
      )}
      {needsKey && (
        <p className="inline-warning">
          <Icon name="key" size={16} />
          <span>This computer has no cdm.convrse.ai SSH key yet.</span>
          <button className="link" onClick={onAddKey}>
            Add the key…
          </button>
        </p>
      )}
      {!consoleOnline && (
        <p className="inline-warning">
          <Spinner size={14} />
          <span>Reaching the console server…</span>
        </p>
      )}
    </section>
  );
}
