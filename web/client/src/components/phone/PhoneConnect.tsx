import type { ConnectAttempt } from "../../lib/store";
import { relativeTime, type RecentBox } from "../../lib/phone";
import { Icon, Spinner } from "../Icon";

interface Props {
  port: string;
  onPort(port: string): void;
  attempt: ConnectAttempt;
  connecting: boolean;
  tunnelUp: boolean;
  blocked: boolean;
  elapsed: number;
  progressLine: string;
  needsKey: boolean;
  consoleOnline: boolean;
  recents: RecentBox[];
  onConnect(port?: string): void;
  onDisconnect(): void;
  onAddKey(): void;
}

/**
 * Sideways connect screen. The port field and Connect sit in the top half of
 * the right column, so the phone's number pad never covers them.
 */
export function PhoneConnect(props: Props) {
  const { port, onPort, attempt, connecting, tunnelUp, blocked, elapsed, progressLine, needsKey, consoleOnline, recents } = props;
  const failed = attempt.phase === "failed" && !connecting;
  const now = Date.now();
  return (
    <main className="ph-connect">
      <section className="ph-connect-left" aria-labelledby="ph-connect-title">
        <p className="ph-eyebrow">Device Control · Convrse</p>
        <h1 id="ph-connect-title">{connecting ? "Connecting…" : failed ? "Couldn't connect" : "Connect a box"}</h1>
        <p className="ph-help">Open ADB Tunnel on the CDM website, then enter the port it shows.</p>
        {recents.length > 0 && (
          <div className="ph-recents">
            <h2 className="ph-label">Recent boxes</h2>
            <ul className="ph-list">
              {recents.map((box) => (
                <li key={box.port}>
                  <button
                    className="ph-item"
                    disabled={connecting || blocked}
                    onClick={() => {
                      onPort(box.port);
                      props.onConnect(box.port);
                    }}
                  >
                    <span className="ph-item-icon" aria-hidden="true">
                      <Icon name="clock" size={20} />
                    </span>
                    <span className="ph-item-text">
                      <strong>{box.label}</strong>
                      <span>
                        port {box.port}
                        {box.project ? ` · ${box.project}` : ""} · {relativeTime(box.at, now)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="ph-note">Leased ports can change. If a box doesn't answer, check its port on the CDM website.</p>
          </div>
        )}
      </section>

      <section className="ph-connect-right" aria-label="Connect">
        <form
          className="ph-connect-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!connecting) props.onConnect();
          }}
        >
          <label className="ph-field glass">
            <span className="ph-field-label">Port</span>
            <input
              value={port}
              onChange={(event) => onPort(event.target.value)}
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              enterKeyHint="go"
              placeholder="17002"
              aria-label="ADB port from the CDM website"
              readOnly={connecting}
              spellCheck={false}
            />
          </label>
          <button className="ph-connect-button" type="submit" disabled={connecting || blocked || !port.trim()} aria-busy={connecting}>
            {connecting ? <Spinner size={18} /> : <Icon name="plug" size={20} />}
            {connecting ? "Connecting…" : "Connect"}
          </button>
        </form>
        {connecting && (
          <div className="ph-progress" role="status">
            <span className="ph-progress-text">{progressLine || "Opening the tunnel on cdm.convrse.ai…"}</span>
            <span className="ph-elapsed">{elapsed} s</span>
            {tunnelUp && (
              <button className="ph-link" onClick={props.onDisconnect}>
                Disconnect
              </button>
            )}
          </div>
        )}
        {failed && (
          <p className="ph-error" role="alert">
            <Icon name="error" size={18} />
            <span>{attempt.error ?? "The connection failed. Check the log for details."}</span>
          </p>
        )}
        {needsKey && (
          <p className="ph-warning">
            <Icon name="key" size={18} />
            <span>The console has no cdm.convrse.ai SSH key yet.</span>
            <button className="ph-link" onClick={props.onAddKey}>
              Add the key…
            </button>
          </p>
        )}
        {!consoleOnline && (
          <p className="ph-warning" role="status">
            <Spinner size={14} />
            <span>Reaching the console…</span>
          </p>
        )}
      </section>
    </main>
  );
}
