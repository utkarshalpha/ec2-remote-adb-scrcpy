import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { EventsClient } from "./lib/events";
import { CONFIRM_OPERATIONS, type Command, type OperationName, type ServerInfo } from "./lib/protocol";
import { initialState, isConnecting, parsePort, reducer } from "./lib/store";
import { deviceTitle, mirrorToggle, presetShortName } from "./lib/view";
import { EmptyState, useElapsed } from "./components/Connect";
import { ConfirmSheet, KeySheet, LogPanel, Popover, Toasts } from "./components/Extras";
import { Icon } from "./components/Icon";
import { AppsPanel, CustomStream, DeviceCard, DisplayPanel, RemotePanel, StatusPill, ToolsPanel } from "./components/Panels";
import { Screen, type MirrorStatus, type ScreenHandle } from "./components/Screen";
import { UsagePanel } from "./components/Usage";
import { PhoneApp } from "./components/phone/PhoneApp";
import { usePhoneLayout } from "./components/phone/usePhoneLayout";

type Tab = "remote" | "apps" | "tools" | "display" | "usage" | "log";
const TABS: Array<{ id: Tab; label: string; icon: string }> = [
  { id: "remote", label: "Remote", icon: "remote" },
  { id: "apps", label: "Apps", icon: "apps" },
  { id: "tools", label: "Tools", icon: "tools" },
  { id: "display", label: "Display", icon: "shield" },
  { id: "usage", label: "Usage", icon: "chart" },
  { id: "log", label: "Log", icon: "terminal" },
];

function remembered<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Remembering the layout is a convenience only.
  }
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [confirming, setConfirming] = useState<OperationName | null>(null);
  const [addingKey, setAddingKey] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [upload, setUpload] = useState<{ name: string; percent: number } | null>(null);
  const [port, setPort] = useState("");
  const [tab, setTab] = useState<Tab>(() => remembered("cdc.inspectorTab", "remote", TABS.map((t) => t.id)));
  const [inspectorOpen, setInspectorOpen] = useState(() => remembered("cdc.inspectorOpen", "1", ["0", "1"]) === "1");
  const [mirror, setMirror] = useState<MirrorStatus>({ supported: true, running: false, starting: false, audio: "none" });
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const [phoneUsage, setPhoneUsage] = useState(false);
  const phone = usePhoneLayout();
  const eventsRef = useRef<EventsClient | null>(null);
  const screenRef = useRef<ScreenHandle>(null);

  const toast = useCallback((level: string, text: string) => dispatch({ type: "toast", level, text }), []);
  const dismiss = useCallback((id: number) => dispatch({ type: "dismiss-toast", id }), []);
  const closeCustom = useCallback(() => setCustomOpen(false), []);

  const send = useCallback(
    (command: Command) => {
      if (eventsRef.current?.send(command)) return true;
      toast("warning", "Not connected to the console yet. Retrying…");
      return false;
    },
    [toast],
  );

  useEffect(() => {
    const client = new EventsClient(
      (event) => dispatch({ type: "server", event }),
      (connection) => {
        dispatch({ type: "connection", connection });
        if (connection === "signed-out") location.assign("login");
      },
    );
    eventsRef.current = client;
    client.start();
    fetch("api/info", { credentials: "same-origin" })
      .then((response) => {
        if (response.status === 401) location.assign("login");
        return response.ok ? response.json() : null;
      })
      .then((body) => body && setInfo(body as ServerInfo))
      .catch(() => undefined);
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      client.stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // The port field starts from the port the session already has.
  const remotePort = state.snapshot?.remote_port;
  useEffect(() => {
    if (remotePort) setPort((current) => current || String(remotePort));
  }, [remotePort]);

  // Usage is sampled only while its tab is showing and the page is visible.
  const connectionOpen = state.connection === "open";
  const usageWanted = (phone ? phoneUsage : inspectorOpen && tab === "usage") && !hidden;
  useEffect(() => {
    if (connectionOpen && eventsRef.current?.send({ cmd: "usage", on: usageWanted })) {
      dispatch({ type: "usage-wanted", on: usageWanted });
    }
  }, [usageWanted, connectionOpen]);

  const chooseTab = (next: Tab) => {
    setTab(next);
    remember("cdc.inspectorTab", next);
    if (!inspectorOpen) toggleInspector(true);
  };
  const toggleInspector = (open: boolean) => {
    setInspectorOpen(open);
    remember("cdc.inspectorOpen", open ? "1" : "0");
  };

  const connect = (value?: string) => {
    const text = (value ?? port).trim();
    if (parsePort(text) === null) {
      // Same reply the server gives, without the round trip.
      dispatch({ type: "connect-request", port: text, at: Date.now() });
      dispatch({
        type: "server",
        event: { type: "toast", level: "warning", text: "Enter the ADB port the CDM website shows, for example 17002." },
      });
      return;
    }
    if (send({ cmd: "connect", port: text })) dispatch({ type: "connect-request", port: text, at: Date.now() });
  };
  const disconnect = () => {
    screenRef.current?.stop();
    if (send({ cmd: "disconnect" })) dispatch({ type: "disconnect-request" });
  };

  const runOp = (name: OperationName) => {
    if (CONFIRM_OPERATIONS[name]) setConfirming(name);
    else send({ cmd: "op", name });
  };

  const install = (files: FileList) => {
    const form = new FormData();
    const names = Array.from(files).map((file) => file.name);
    for (const file of Array.from(files)) form.append("files", file, file.name);
    const label = names.length === 1 ? names[0] : `${names.length} files`;
    setUpload({ name: label, percent: 0 });
    const request = new XMLHttpRequest();
    request.open("POST", "api/apk");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) setUpload({ name: label, percent: Math.round((event.loaded / event.total) * 100) });
    };
    request.onload = () => {
      setUpload(null);
      if (request.status >= 400) {
        let detail = request.statusText;
        try {
          detail = JSON.parse(request.responseText).detail ?? detail;
        } catch {
          // keep the status text
        }
        toast("error", `Install failed: ${detail}`);
      }
    };
    request.onerror = () => {
      setUpload(null);
      toast("error", "The upload did not reach the console.");
    };
    request.send(form);
  };

  const snapshot = state.snapshot;
  const ready = Boolean(snapshot?.device);
  const connected = Boolean(snapshot?.connected);
  const connecting = isConnecting(state) || (connected && !ready);
  const mode = info?.mode ?? snapshot?.mode;
  const needsKey = snapshot?.mode === "local" && snapshot.has_key === false;
  const captureRunning = Boolean(snapshot?.capture_running);
  const capture = state.buttons.capture
    ? { text: state.buttons.capture.text || "Start 30-minute session", running: captureRunning }
    : { text: captureRunning ? "Stop session" : "Start 30-minute session", running: captureRunning };
  const confirm = confirming ? CONFIRM_OPERATIONS[confirming] : undefined;
  const elapsed = useElapsed(state.connect.startedAt, connecting);
  const progressLine = connecting ? (state.log[state.log.length - 1] ?? "") : "";
  const title = ready ? deviceTitle(snapshot) : connecting ? "Connecting…" : "No device";
  const presetLabel = snapshot?.presets.find((p) => p.name === snapshot.preset)?.label ?? snapshot?.preset ?? "";
  const toggle = mirrorToggle(mirror.running);
  const route = snapshot?.route && snapshot.route !== "Not connected" ? snapshot.route : "";

  const form = {
    port,
    onPort: setPort,
    connected: connected && !connecting,
    connecting,
    blocked: needsKey || !connectionOpen,
    onConnect: () => connect(),
    onDisconnect: disconnect,
  };

  // Toasts and sheets: the same in both layouts.
  const overlays = (
    <>
      <Toasts toasts={state.toasts} onDismiss={dismiss} />

      {confirm && confirming && (
        <ConfirmSheet
          title={confirm.title}
          text={confirm.text}
          action={confirm.action}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            send({ cmd: "op", name: confirming, confirmed: true });
            setConfirming(null);
          }}
        />
      )}
      {addingKey && (
        <KeySheet
          onClose={() => setAddingKey(false)}
          onDone={(text) => {
            setAddingKey(false);
            toast("info", text);
            send({ cmd: "state" });
          }}
        />
      )}
    </>
  );

  if (phone) {
    return (
      <PhoneApp
        layout={phone}
        state={state}
        info={info}
        ready={ready}
        connected={connected}
        connecting={connecting}
        needsKey={needsKey}
        elapsed={elapsed}
        progressLine={progressLine}
        port={port}
        onPort={setPort}
        connect={connect}
        disconnect={disconnect}
        send={send}
        runOp={runOp}
        install={install}
        upload={upload}
        capture={capture}
        onAddKey={() => setAddingKey(true)}
        onClearLog={() => dispatch({ type: "clear-log" })}
        onToast={toast}
        onUsageWanted={setPhoneUsage}
        overlays={overlays}
      />
    );
  }

  return (
    <div className={`app${inspectorOpen ? " has-inspector" : ""}`}>
      <div className="wallpaper" aria-hidden="true">
        <span className="blob b1" />
        <span className="blob b2" />
        <span className="blob b3" />
      </div>

      <div className="topbar">
        <header className="toolbar glass" role="toolbar" aria-label="Device Control">
          <div className="tb-group tb-title">
            <img src="static/convrse-logo.png" alt="Convrse" className="logo" />
            <h1 title={snapshot?.identity?.details ?? undefined}>{title}</h1>
            <span title={route || undefined}>
              <StatusPill text={state.tunnel.text} tone={state.tunnel.tone} busy={connecting} />
            </span>
            {ready && (
              <button className="tb-button" title="Disconnect from this device" onClick={disconnect}>
                <Icon name="unplug" size={16} />
                <span>Disconnect</span>
              </button>
            )}
          </div>

          {ready && <span className="tb-divider" aria-hidden="true" />}

          <div className="tb-group tb-view">
            {ready && snapshot && snapshot.devices.length > 1 && (
              <select
                className="tb-select"
                aria-label="Device"
                title="Device"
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
            {ready && snapshot && (
              <span className="anchor">
                <span className="preset-control" title={presetLabel}>
                  <span className="preset-name" aria-hidden="true">
                    {presetShortName(presetLabel, snapshot.preset)}
                  </span>
                  <Icon name="chevron" size={14} />
                  <select
                    className="preset-select"
                    aria-label={`Stream quality: ${presetLabel}`}
                    value={snapshot.preset}
                    onChange={(event) => {
                      send({ cmd: "preset", name: event.target.value });
                      if (event.target.value === "Custom") setCustomOpen(true);
                    }}
                  >
                    {snapshot.presets.map((preset) => (
                      <option key={preset.name} value={preset.name}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </span>
                {snapshot.preset === "Custom" && (
                  <button
                    className="icon-button"
                    title="Custom stream settings…"
                    aria-label="Custom stream settings"
                    aria-expanded={customOpen}
                    onClick={() => setCustomOpen(!customOpen)}
                  >
                    <Icon name="slider" size={16} />
                  </button>
                )}
                <Popover open={customOpen && snapshot.preset === "Custom"} onClose={closeCustom}>
                  <CustomStream snapshot={snapshot} send={send} onDone={closeCustom} />
                </Popover>
              </span>
            )}

            {ready && (
              // Not prominent: while idle, the screen's own "Start mirror" is the one primary action.
              <button
                className={`tb-button${mirror.running ? " is-on" : ""}`}
                onClick={() => (toggle.action === "stop" ? screenRef.current?.stop() : screenRef.current?.start())}
                disabled={!mirror.supported}
                title={toggle.title}
                aria-pressed={mirror.running}
              >
                <Icon name={toggle.icon} size={16} />
                <span>{toggle.label}</span>
              </button>
            )}
            {ready && (
              <>
                <button
                  className="icon-button"
                  onClick={() => screenRef.current?.toggleAudio()}
                  disabled={mirror.audio === "none"}
                  title={mirror.audio === "none" ? "No device audio" : mirror.audio === "on" ? "Mute device audio" : "Play device audio"}
                  aria-label={mirror.audio === "on" ? "Mute device audio" : "Play device audio"}
                  aria-pressed={mirror.audio === "on"}
                >
                  <Icon name={mirror.audio === "on" ? "sound" : "mute"} size={16} />
                </button>
                <button className="icon-button" onClick={() => screenRef.current?.rotate()} disabled={!mirror.running} title="Rotate" aria-label="Rotate">
                  <Icon name="rotate" size={16} />
                </button>
                <button className="icon-button" onClick={() => screenRef.current?.fullscreen()} disabled={!ready} title="Full screen" aria-label="Full screen">
                  <Icon name="fullscreen" size={16} />
                </button>
              </>
            )}
            <span className="tb-divider" aria-hidden="true" />
            <button
              className={`icon-button${inspectorOpen ? " is-on" : ""}`}
              onClick={() => toggleInspector(!inspectorOpen)}
              title={inspectorOpen ? "Hide controls" : "Show controls"}
              aria-label={inspectorOpen ? "Hide controls" : "Show controls"}
              aria-pressed={inspectorOpen}
              aria-controls="inspector"
            >
              <Icon name="inspector" size={16} />
            </button>
            {info?.auth === "password" && (
              <form method="post" action="logout" className="signout">
                <span className="operator" title="Signed in">
                  {info?.operator ?? snapshot?.operator}
                </span>
                <button className="icon-button" type="submit" title="Sign out" aria-label="Sign out">
                  <Icon name="signout" size={16} />
                </button>
              </form>
            )}
          </div>
          {state.connection !== "open" && (
            <div className="console-banner" role="status">
              {state.connection === "connecting" ? "Reaching the console…" : "Console offline · retrying"}
            </div>
          )}
        </header>
      </div>

      <main className="stage">
        <Screen
          ref={screenRef}
          deviceReady={ready}
          mirrorState={state.mirror.state}
          mirrorDetail={state.mirror.detail}
          restartToken={state.mirrorRestart}
          onToast={toast}
          onStatus={setMirror}
        />
        {!ready && (
          <EmptyState
            form={form}
            attempt={state.connect}
            elapsed={elapsed}
            progressLine={progressLine}
            needsKey={needsKey}
            onAddKey={() => setAddingKey(true)}
            consoleOnline={connectionOpen}
            tunnelUp={connected}
          />
        )}
      </main>

      <aside id="inspector" className={`inspector glass${inspectorOpen ? "" : " is-closed"}`} aria-label="Controls" hidden={!inspectorOpen}>
        <div className="segmented" role="tablist" aria-label="Control sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              role="tab"
              id={`tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`panel-${item.id}`}
              className={tab === item.id ? "is-selected" : ""}
              onClick={() => chooseTab(item.id)}
              title={item.label}
            >
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
              {item.id === "tools" && state.downloads.length > 0 && <span className="badge">{state.downloads.length}</span>}
            </button>
          ))}
        </div>
        {ready && snapshot && tab !== "log" && <DeviceCard snapshot={snapshot} onRefresh={() => send({ cmd: "refresh" })} />}
        <div
          className={`inspector-body${tab === "log" ? " is-log" : ""}`}
          role="tabpanel"
          id={`panel-${tab}`}
          aria-labelledby={`tab-${tab}`}
        >
          {!ready && tab !== "usage" && tab !== "display" && tab !== "log" && (
            <p className="inspector-note">
              <Icon name="info" size={14} />
              <span>Connect a device to use these controls.</span>
            </p>
          )}
          {tab === "remote" && <RemotePanel ready={ready} send={send} runOp={runOp} />}
          {tab === "apps" && <AppsPanel ready={ready} currentApp={state.vars.current_app ?? ""} runOp={runOp} />}
          {tab === "tools" && (
            <ToolsPanel
              ready={ready}
              runOp={runOp}
              onInstall={install}
              upload={upload}
              capture={capture}
              sessionStatus={state.vars.session_status ?? ""}
              sessionDetail={state.vars.session_detail ?? ""}
              showLaunchClaude={mode === "local"}
              downloads={state.downloads}
            />
          )}
          {tab === "display" && (
            <DisplayPanel ready={ready} enabled={Boolean(snapshot?.display_protection)} guard={state.guard} send={send} />
          )}
          {tab === "usage" && <UsagePanel latest={state.usage.latest} history={state.usage.history} status={state.usage.status} />}
          {tab === "log" && <LogPanel lines={state.log} onClear={() => dispatch({ type: "clear-log" })} onToast={toast} />}
        </div>
      </aside>

      {overlays}
    </div>
  );
}
