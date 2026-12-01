import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { EventsClient } from "./lib/events";
import { CONFIRM_OPERATIONS, type Command, type OperationName, type ServerInfo } from "./lib/protocol";
import { initialState, reducer } from "./lib/store";
import { Console, ConfirmDialog, Downloads, KeyDialog, Toasts } from "./components/Extras";
import { ConnectionCard, GuardCard, Pill, RecoveryCard, RemoteCard, StreamCard, ToolsCard } from "./components/Panels";
import { Screen } from "./components/Screen";
import { UsageCard } from "./components/Usage";

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [confirming, setConfirming] = useState<OperationName | null>(null);
  const [addingKey, setAddingKey] = useState(false);
  const [upload, setUpload] = useState<{ name: string; percent: number } | null>(null);
  const [usageOpen, setUsageOpen] = useState(() => {
    try {
      return localStorage.getItem("cdc.usageOpen") === "1";
    } catch {
      return false;
    }
  });
  const eventsRef = useRef<EventsClient | null>(null);

  const toast = useCallback((level: string, text: string) => dispatch({ type: "toast", level, text }), []);
  const dismiss = useCallback((id: number) => dispatch({ type: "dismiss-toast", id }), []);

  const send = useCallback(
    (command: Command) => {
      if (!eventsRef.current?.send(command)) toast("warning", "Not connected to the console yet. Retrying…");
    },
    [toast],
  );

  useEffect(() => {
    const client = new EventsClient(
      (event) => dispatch({ type: "server", event }),
      (connection) => {
        dispatch({ type: "connection", connection });
        if (connection === "signed-out") location.assign("/login");
      },
    );
    eventsRef.current = client;
    client.start();
    fetch("/api/info", { credentials: "same-origin" })
      .then((response) => {
        if (response.status === 401) location.assign("/login");
        return response.ok ? response.json() : null;
      })
      .then((body) => body && setInfo(body as ServerInfo))
      .catch(() => undefined);
    return () => client.stop();
  }, []);

  // Usage is sampled only while its card is open and the tab is visible.
  const connectionOpen = state.connection === "open";
  useEffect(() => {
    if (!connectionOpen) return;
    const update = () => eventsRef.current?.send({ cmd: "usage", on: usageOpen && !document.hidden });
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [usageOpen, connectionOpen]);

  const toggleUsage = (open: boolean) => {
    setUsageOpen(open);
    try {
      localStorage.setItem("cdc.usageOpen", open ? "1" : "0");
    } catch {
      // Remembering the panel is a convenience only.
    }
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
    request.open("POST", "/api/apk");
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
  const mode = info?.mode ?? snapshot?.mode;
  const captureRunning = Boolean(snapshot?.capture_running);
  const capture = state.buttons.capture
    ? { text: state.buttons.capture.text || "Start 30-minute session", running: captureRunning }
    : { text: captureRunning ? "Stop session" : "Start 30-minute session", running: captureRunning };
  const confirm = confirming ? CONFIRM_OPERATIONS[confirming] : undefined;

  return (
    <div className="app">
      <header className="appbar">
        <img src="/static/convrse-logo.png" alt="" className="logo" />
        <h1>Device Control</h1>
        <span className="status-text">{state.vars.status ?? "Ready"}</span>
        <span className="spacer" />
        {state.connection !== "open" && (
          <Pill text={state.connection === "connecting" ? "Connecting to console…" : "Console offline, retrying…"} tone="pending" />
        )}
        {snapshot?.identity && <Pill text={snapshot.identity.label} tone="online" />}
        {mode === "gateway" && (
          <form method="post" action="/logout">
            <span className="operator">{info?.operator ?? snapshot?.operator}</span>
            <button className="small" type="submit">Sign out</button>
          </form>
        )}
      </header>

      <main className="workspace">
        <div className="left">
          <Screen
            deviceReady={ready}
            mirrorState={state.mirror.state}
            mirrorDetail={state.mirror.detail}
            restartToken={state.mirrorRestart}
            onToast={toast}
          />
          <Console lines={state.log} onClear={() => dispatch({ type: "clear-log" })} onToast={toast} />
        </div>
        <aside className="right" aria-label="Controls">
          <ConnectionCard snapshot={snapshot} tunnel={state.tunnel} send={send} onAddKey={() => setAddingKey(true)} />
          <RemoteCard ready={ready} send={send} runOp={runOp} />
          <RecoveryCard ready={ready} currentApp={state.vars.current_app ?? ""} runOp={runOp} />
          <ToolsCard
            ready={ready}
            runOp={runOp}
            onInstall={install}
            upload={upload}
            capture={capture}
            sessionStatus={state.vars.session_status ?? ""}
            sessionDetail={state.vars.session_detail ?? ""}
            showLaunchClaude={mode === "local"}
          />
          <GuardCard ready={ready} enabled={Boolean(snapshot?.display_protection)} guard={state.guard} send={send} />
          <StreamCard snapshot={snapshot} send={send} />
          <UsageCard
            open={usageOpen}
            onToggle={toggleUsage}
            latest={state.usage.latest}
            history={state.usage.history}
            status={state.usage.status}
          />
          {/* Tablet card and device history (desktop 2.8) go here once the
              server sends their data; the web server does not yet. */}
          <Downloads downloads={state.downloads} />
        </aside>
      </main>

      <Toasts toasts={state.toasts} onDismiss={dismiss} />
      {confirm && confirming && (
        <ConfirmDialog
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
        <KeyDialog
          onClose={() => setAddingKey(false)}
          onDone={(text) => {
            setAddingKey(false);
            toast("info", text);
            send({ cmd: "state" });
          }}
        />
      )}
    </div>
  );
}
