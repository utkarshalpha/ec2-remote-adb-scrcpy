import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Command, OperationName, ServerInfo } from "../../lib/protocol";
import type { State } from "../../lib/store";
import {
  addRecent,
  KEYBOARD_FILLER,
  keyboardDiff,
  keyboardNeedsReset,
  keyPress,
  loadRecents,
  readFlag,
  saveRecents,
  writeFlag,
  type PhoneLayout,
  type RecentBox,
} from "../../lib/phone";
import { goFullscreenLandscape, OWN_FULLSCREEN_ATTR, tapWantsFullscreen } from "../../lib/fullscreen";
import { KEYCODE } from "../../lib/keys";
import { LogPanel } from "../Extras";
import { Icon } from "../Icon";
import { AppsPanel, DisplayPanel, ToolsPanel } from "../Panels";
import { UsagePanel } from "../Usage";
import { PhoneConnect } from "./PhoneConnect";
import { PhonePicture, type PictureHandle, type PictureStatus } from "./PhonePicture";
import { TouchPad } from "./TouchPad";
import "./phone.css";

type DrawerTab = "apps" | "tools" | "display" | "usage" | "log";
const DRAWER_TABS: Array<{ id: DrawerTab; label: string }> = [
  { id: "apps", label: "Apps" },
  { id: "tools", label: "Tools" },
  { id: "display", label: "Display" },
  { id: "usage", label: "Usage" },
  { id: "log", label: "Log" },
];
const RAIL_HIDDEN_KEY = "cdc.phoneRailHidden";

export interface PhoneAppProps {
  layout: Exclude<PhoneLayout, null>;
  state: State;
  info: ServerInfo | null;
  ready: boolean;
  connected: boolean;
  connecting: boolean;
  needsKey: boolean;
  elapsed: number;
  progressLine: string;
  port: string;
  onPort(port: string): void;
  connect(port?: string): void;
  disconnect(): void;
  send(command: Command): boolean;
  runOp(name: OperationName): void;
  install(files: FileList): void;
  upload: { name: string; percent: number } | null;
  capture: { text: string; running: boolean };
  onAddKey(): void;
  onClearLog(): void;
  onToast(level: string, text: string): void;
  onUsageWanted(on: boolean): void;
  /** Toasts and sheets, rendered by the app shell. */
  overlays: ReactNode;
}

export function PhoneApp(props: PhoneAppProps) {
  const { layout, state, ready, send } = props;
  const snapshot = state.snapshot;
  const pictureRef = useRef<PictureHandle>(null);
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const keyboardValue = useRef(KEYBOARD_FILLER);
  const composing = useRef(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [picture, setPicture] = useState<PictureStatus>({ supported: true, running: false, aspect: 16 / 9 });
  const [railHidden, setRailHidden] = useState(() => readFlag(RAIL_HIDDEN_KEY));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("apps");
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [recents, setRecents] = useState<RecentBox[]>(() => loadRecents());
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const label = snapshot?.identity?.label || snapshot?.devices.find((d) => d.address === snapshot?.device)?.label || snapshot?.device || "";
  const project = snapshot?.identity?.project?.trim() ?? "";
  const remotePort = snapshot?.remote_port ? String(snapshot.remote_port) : "";
  const chip = ready ? [label, remotePort].filter(Boolean).join(" · ") : "";
  const caps = snapshot?.capabilities;
  const fallbackAspect = caps?.width && caps?.height ? caps.width / caps.height : 16 / 9;
  const canFullscreen = typeof document !== "undefined" && Boolean(document.fullscreenEnabled);

  // Usage is sampled only while its drawer tab is showing.
  const { onUsageWanted } = props;
  useEffect(() => {
    onUsageWanted(drawerOpen && drawerTab === "usage");
  }, [drawerOpen, drawerTab, onUsageWanted]);

  // Remember a box once it answers, for the connect screen's recent list.
  const phase = state.connect.phase;
  useEffect(() => {
    if (phase !== "online" || !ready || !remotePort || !label) return;
    setRecents((list) => {
      const next = addRecent(list, { label, project, port: remotePort, at: Date.now() });
      saveRecents(next);
      return next;
    });
  }, [phase, ready, remotePort, label, project]);

  // Upright phones show only the turn-your-phone screen; the rest stays mounted
  // (so the mirror keeps running) but out of reach.
  useEffect(() => {
    rootRef.current?.toggleAttribute("inert", layout === "rotate");
  }, [layout]);

  // On a phone the first tap anywhere goes full screen and sideways, and so
  // does any tap while the phone is upright. The browser allows full screen
  // only inside a tap, and for a finger that is the pointerup.
  const firstTap = useRef(true);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useEffect(() => {
    const onTap = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const wanted = tapWantsFullscreen({
        firstTap: firstTap.current,
        upright: layoutRef.current === "rotate",
        alreadyFullscreen: Boolean(document.fullscreenElement),
        onOwnControl: Boolean(target?.closest(`[${OWN_FULLSCREEN_ATTR}]`)),
      });
      firstTap.current = false;
      if (wanted) void goFullscreenLandscape();
    };
    document.addEventListener("pointerup", onTap, true);
    return () => document.removeEventListener("pointerup", onTap, true);
  }, []);

  useEffect(() => {
    if (!ready) {
      setDrawerOpen(false);
      setKeyboardOpen(false);
    }
  }, [ready]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Keys go over the mirror's own channel while it runs (fast), otherwise
  // through the console as an adb keyevent.
  const pressKey = useCallback(
    (code: number) => {
      if (pictureRef.current?.control(keyPress(code))) return;
      send({ cmd: "key", code: String(code) });
    },
    [send],
  );

  const toggleRail = (hidden: boolean) => {
    setRailHidden(hidden);
    writeFlag(RAIL_HIDDEN_KEY, hidden);
  };

  const openDrawer = () => setDrawerOpen(true);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    window.setTimeout(() => moreRef.current?.focus(), 0);
  }, []);
  useEffect(() => {
    if (!drawerOpen) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && closeDrawer();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, closeDrawer]);

  // ------------------------------------------------------------- keyboard --
  const resetKeyboard = () => {
    const field = keyboardRef.current;
    if (!field) return;
    field.value = KEYBOARD_FILLER;
    field.setSelectionRange(KEYBOARD_FILLER.length, KEYBOARD_FILLER.length);
    keyboardValue.current = KEYBOARD_FILLER;
  };
  const openKeyboard = () => {
    const field = keyboardRef.current;
    if (!field) return;
    if (keyboardOpen) {
      field.blur();
      return;
    }
    resetKeyboard();
    // Synchronously, inside the tap: iOS only raises the keyboard from a user gesture.
    field.focus();
  };
  // Sends each change as it happens, also while a keyboard composes a word
  // (Android keeps the whole word in composition); only the reset waits.
  const flushKeyboard = () => {
    const field = keyboardRef.current;
    if (!field) return;
    const messages = keyboardDiff(keyboardValue.current, field.value);
    keyboardValue.current = field.value;
    if (messages.length && !pictureRef.current?.control(messages)) {
      props.onToast("info", "Start the screen to type into the device.");
    }
    if (!composing.current && keyboardNeedsReset(field.value)) resetKeyboard();
  };
  const keepKeyboard = () => {
    if (document.activeElement !== keyboardRef.current) keyboardRef.current?.focus();
  };

  const startFullscreen = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    await goFullscreenLandscape();
  };

  const toolsProps = {
    ready,
    runOp: props.runOp,
    onInstall: props.install,
    upload: props.upload,
    capture: props.capture,
    sessionStatus: state.vars.session_status ?? "",
    sessionDetail: state.vars.session_detail ?? "",
    showLaunchClaude: false, // it opens a terminal on the console's computer, not on this phone
    downloads: state.downloads,
  };

  const showMain = ready;

  return (
    <div className={`phone${railHidden ? " rail-hidden" : ""}`}>
      <div className="ph-root" ref={rootRef} aria-hidden={layout === "rotate"}>
        {!showMain ? (
          <PhoneConnect
            port={props.port}
            onPort={props.onPort}
            attempt={state.connect}
            connecting={props.connecting}
            tunnelUp={props.connected}
            blocked={props.needsKey || state.connection !== "open"}
            elapsed={props.elapsed}
            progressLine={props.progressLine}
            needsKey={props.needsKey}
            consoleOnline={state.connection === "open"}
            recents={recents}
            onConnect={props.connect}
            onDisconnect={props.disconnect}
            onAddKey={props.onAddKey}
          />
        ) : null}
        <main
          className={`ph-main${showMain ? "" : " is-hidden"}`}
          aria-hidden={!showMain}
          style={{ "--ar": picture.aspect } as CSSProperties}
        >
          <PhonePicture
            ref={pictureRef}
            deviceReady={ready}
            fallbackAspect={fallbackAspect}
            chip={chip}
            autoStart
            mirrorDetail={state.mirror.detail}
            keyboardOpen={keyboardOpen}
            onKeepKeyboard={keepKeyboard}
            onToast={props.onToast}
            onStatus={setPicture}
          />
          {!railHidden ? (
            <aside className="ph-rail" aria-label="Remote">
              <button className="ph-grip" aria-label="Hide the controls" title="Hide the controls" onClick={() => toggleRail(true)}>
                <Icon name="right" size={18} />
              </button>
              <TouchPad press={pressKey} disabled={!ready} repeat={picture.running} />
              <div className="ph-row">
                <button className="ph-key" aria-label="Back" onClick={() => pressKey(KEYCODE.BACK)}>
                  <Icon name="back" size={22} />
                </button>
                <button className="ph-key" aria-label="Home" onClick={() => pressKey(KEYCODE.HOME)}>
                  <Icon name="home" size={22} />
                </button>
              </div>
              <div className="ph-row">
                <div className="ph-vol" role="group" aria-label="Volume">
                  <button aria-label="Volume up" onClick={() => pressKey(KEYCODE.VOLUME_UP)}>
                    <Icon name="plus" size={20} />
                  </button>
                  <span aria-hidden="true">VOL</span>
                  <button aria-label="Volume down" onClick={() => pressKey(KEYCODE.VOLUME_DOWN)}>
                    <Icon name="minus" size={20} />
                  </button>
                </div>
                <div className="ph-col">
                  <button className="ph-key" aria-label="Play or pause" onClick={() => pressKey(KEYCODE.MEDIA_PLAY_PAUSE)}>
                    <Icon name="play" size={22} />
                  </button>
                  <button
                    className={`ph-key${keyboardOpen ? " is-on" : ""}`}
                    aria-label={keyboardOpen ? "Hide the keyboard" : "Type on the device"}
                    aria-pressed={keyboardOpen}
                    onClick={openKeyboard}
                    disabled={!picture.running}
                    title={picture.running ? undefined : "Start the screen to type"}
                  >
                    <Icon name="keyboard" size={22} />
                  </button>
                </div>
              </div>
              <button className="ph-more" ref={moreRef} onClick={openDrawer} aria-haspopup="dialog" aria-expanded={drawerOpen}>
                <Icon name="more" size={20} />
                More
              </button>
            </aside>
          ) : (
            <button className="ph-showtab" onClick={() => toggleRail(false)} aria-label="Show the controls">
              <Icon name="left" size={18} />
              Controls
            </button>
          )}
        </main>

        <textarea
          ref={keyboardRef}
          className="ph-keyboard-field"
          aria-label="Text to type on the device"
          defaultValue={KEYBOARD_FILLER}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          tabIndex={-1}
          onFocus={() => setKeyboardOpen(true)}
          onBlur={() => setKeyboardOpen(false)}
          onInput={flushKeyboard}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => {
            composing.current = false;
            flushKeyboard();
          }}
        />

        {drawerOpen && ready && (
          <>
            <div className="ph-scrim" onClick={closeDrawer} aria-hidden="true" />
            <aside className="ph-drawer glass" role="dialog" aria-modal="true" aria-labelledby="ph-drawer-title">
              <header className="ph-drawer-head">
                <div className="ph-drawer-title">
                  <h2 id="ph-drawer-title">{label}</h2>
                  {(project || remotePort) && <p>{[project, remotePort && `port ${remotePort}`].filter(Boolean).join(" · ")}</p>}
                </div>
                <button className="ph-close" ref={closeRef} onClick={closeDrawer} aria-label="Close">
                  <Icon name="close" size={22} />
                </button>
              </header>
              <div className="ph-actions">
                <button
                  className="ph-chip-button"
                  onClick={() => (picture.running ? pictureRef.current?.stop() : pictureRef.current?.start())}
                  disabled={!picture.supported}
                >
                  <Icon name={picture.running ? "stop" : "play_mirror"} size={18} />
                  {picture.running ? "Stop screen" : "Show screen"}
                </button>
                {canFullscreen && (
                  <button className="ph-chip-button" onClick={startFullscreen} data-own-fullscreen="">
                    <Icon name="fullscreen" size={18} />
                    {fullscreen ? "Exit full screen" : "Full screen"}
                  </button>
                )}
                <button className="ph-chip-button" onClick={props.disconnect}>
                  <Icon name="unplug" size={18} />
                  Disconnect
                </button>
                {props.info?.auth === "password" && (
                  <form method="post" action="logout">
                    <button className="ph-chip-button" type="submit">
                      <Icon name="signout" size={18} />
                      Sign out
                    </button>
                  </form>
                )}
              </div>
              <div className="ph-seg" role="tablist" aria-label="Sections">
                {DRAWER_TABS.map((item) => (
                  <button
                    key={item.id}
                    role="tab"
                    id={`ph-tab-${item.id}`}
                    aria-selected={drawerTab === item.id}
                    aria-controls="ph-panel"
                    className={drawerTab === item.id ? "is-on" : ""}
                    onClick={() => setDrawerTab(item.id)}
                  >
                    {item.label}
                    {item.id === "tools" && state.downloads.length > 0 && <span className="ph-badge">{state.downloads.length}</span>}
                  </button>
                ))}
              </div>
              <div className={`ph-panel${drawerTab === "log" ? " is-log" : ""}`} role="tabpanel" id="ph-panel" aria-labelledby={`ph-tab-${drawerTab}`}>
                {drawerTab === "apps" && <AppsPanel ready={ready} currentApp={state.vars.current_app ?? ""} runOp={props.runOp} />}
                {drawerTab === "tools" && <ToolsPanel {...toolsProps} />}
                {drawerTab === "display" && (
                  <DisplayPanel ready={ready} enabled={Boolean(snapshot?.display_protection)} guard={state.guard} send={send} />
                )}
                {drawerTab === "usage" && (
                  <UsagePanel latest={state.usage.latest} history={state.usage.history} status={state.usage.status} />
                )}
                {drawerTab === "log" && <LogPanel lines={state.log} onClear={props.onClearLog} onToast={props.onToast} />}
              </div>
            </aside>
          </>
        )}
      </div>

      {layout === "rotate" && (
        <section className="ph-rotate" aria-labelledby="ph-rotate-title">
          <svg viewBox="0 0 120 120" width="120" height="120" aria-hidden="true" className="ph-rotate-art">
            <rect x="40" y="18" width="40" height="72" rx="9" className="ph-rotate-old" />
            <rect x="24" y="52" width="72" height="40" rx="9" className="ph-rotate-new" />
            <path d="M86 30a30 30 0 0 1 14 26M100 46v10h-10" className="ph-rotate-new" />
          </svg>
          <h1 id="ph-rotate-title">Turn your phone sideways</h1>
          {canFullscreen && <p className="ph-rotate-hint">Or tap anywhere to go full screen.</p>}
        </section>
      )}

      {props.overlays}
    </div>
  );
}
