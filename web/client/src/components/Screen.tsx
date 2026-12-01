import { useCallback, useEffect, useRef, useState } from "react";
import { toDevice, wheelToScroll } from "../lib/coords";
import { mapKey } from "../lib/keys";
import { MirrorClient, webCodecsSupported } from "../lib/mirror";
import { KEY_DOWN, KEY_UP, MOTION_DOWN, MOTION_MOVE, MOTION_UP } from "../lib/protocol";
import { Icon } from "./Icon";

interface Props {
  deviceReady: boolean;
  mirrorState: string;
  mirrorDetail: string;
  restartToken: number;
  onToast(level: string, text: string): void;
}

export function Screen({ deviceReady, mirrorState, mirrorDetail, restartToken, onToast }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clientRef = useRef<MirrorClient | null>(null);
  const pressed = useRef<"touch" | "back" | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [localState, setLocalState] = useState<string>("stopped");
  const [audio, setAudio] = useState<"none" | "muted" | "on">("none");
  const supported = webCodecsSupported();

  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !supported) return;
    const client = new MirrorClient(canvas, {
      onState: (state, detail) => {
        setLocalState(state);
        if (state === "failed" && detail) toastRef.current("error", detail);
        if (state === "stopped") setAudio("none");
      },
      onSize: (width, height) => setSize({ width, height }),
      onClipboard: (text) => {
        navigator.clipboard?.writeText(text).then(
          () => toastRef.current("info", "Copied the device clipboard to this computer."),
          () => undefined,
        );
      },
      onAudio: (available) => setAudio(available ? (client.audio.isMuted() ? "muted" : "on") : "none"),
    });
    clientRef.current = client;
    return () => {
      client.close();
      clientRef.current = null;
    };
  }, [supported]);

  // The server asks for a restart when the stream preset changes.
  useEffect(() => {
    if (restartToken > 0 && clientRef.current?.running) clientRef.current.start();
  }, [restartToken]);

  // A device that goes away takes its mirror with it.
  useEffect(() => {
    if (!deviceReady) clientRef.current?.stop();
  }, [deviceReady]);

  const start = () => {
    clientRef.current?.start();
    canvasRef.current?.focus();
  };
  const stop = () => clientRef.current?.stop();

  const point = useCallback((event: { clientX: number; clientY: number }, clamp = false) => {
    const canvas = canvasRef.current;
    const client = clientRef.current;
    if (!canvas || !client || !client.width) return null;
    const rect = canvas.getBoundingClientRect();
    return toDevice(event.clientX, event.clientY, rect, client.width, client.height, clamp);
  }, []);

  const sendTouch = (action: number, event: React.PointerEvent) => {
    const client = clientRef.current;
    const position = point(event, action !== MOTION_DOWN);
    if (!client || !position) return false;
    client.send({
      t: "touch",
      a: action,
      x: position.x,
      y: position.y,
      w: client.width,
      h: client.height,
      mouse: event.pointerType === "mouse",
    });
    return true;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.focus();
    if (event.button === 2) {
      clientRef.current?.send({ t: "back", a: KEY_DOWN });
      pressed.current = "back";
      return;
    }
    if (event.button === 1) {
      clientRef.current?.send({ t: "key", a: KEY_DOWN, code: 3, repeat: 0, meta: 0 });
      clientRef.current?.send({ t: "key", a: KEY_UP, code: 3, repeat: 0, meta: 0 });
      return;
    }
    if (event.button !== 0) return;
    if (sendTouch(MOTION_DOWN, event)) {
      pressed.current = "touch";
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pressed.current === "touch") sendTouch(MOTION_MOVE, event);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pressed.current === "back") clientRef.current?.send({ t: "back", a: KEY_UP });
    else if (pressed.current === "touch") sendTouch(MOTION_UP, event);
    pressed.current = null;
  };

  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    const client = clientRef.current;
    const position = point(event);
    if (!client || !position) return;
    const { dx, dy } = wheelToScroll(event.deltaX, event.deltaY, event.deltaMode);
    client.send({ t: "scroll", x: position.x, y: position.y, w: client.width, h: client.height, dx, dy });
  };

  const onKey = (event: React.KeyboardEvent<HTMLCanvasElement>, down: boolean) => {
    const client = clientRef.current;
    if (!client?.running) return;
    const action = mapKey(event);
    if (!action) return;
    if (action.kind === "paste") return; // handled by the paste event
    event.preventDefault();
    if (action.kind === "text") {
      if (down) client.send({ t: "text", s: action.text });
      return;
    }
    client.send({ t: "key", a: down ? KEY_DOWN : KEY_UP, code: action.code, repeat: event.repeat ? 1 : 0, meta: action.meta });
  };

  const onPaste = (event: React.ClipboardEvent<HTMLCanvasElement>) => {
    const text = event.clipboardData.getData("text/plain");
    if (text && clientRef.current?.running) {
      event.preventDefault();
      clientRef.current.send({ t: "clipboard", s: text, paste: true });
    }
  };

  const toggleAudio = async () => {
    const client = clientRef.current;
    if (!client || audio === "none") return;
    const mute = audio === "on";
    await client.audio.setMuted(mute);
    setAudio(mute ? "muted" : "on");
  };

  const fullscreen = () => {
    const stage = canvasRef.current?.parentElement;
    if (!stage) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.requestFullscreen();
  };

  const running = localState === "running" || localState === "starting";
  const showCanvas = running && size.width > 0;
  let overlay: string | null = null;
  if (!supported) {
    overlay = "This browser cannot decode the device's video. Use a current Chrome, Edge or Safari (WebCodecs).";
  } else if (!deviceReady) {
    overlay = "Connect a device to see its screen.";
  } else if (localState === "starting" || mirrorState === "starting") {
    overlay = "Starting the mirror…";
  } else if (localState === "failed" || mirrorState === "failed") {
    overlay = mirrorDetail ? `The mirror stopped: ${mirrorDetail}` : "The mirror stopped.";
  } else if (!running) {
    overlay = "The device is ready. Start the mirror to see its screen.";
  }

  return (
    <section className="stage-wrap" aria-label="Device screen">
      <div className="stage-bar">
        {!running ? (
          <button className="primary" onClick={start} disabled={!deviceReady || !supported}>
            Start mirror
          </button>
        ) : (
          <button onClick={stop}>Stop mirror</button>
        )}
        <button onClick={start} disabled={!deviceReady || !supported || !running} title="Reconnect the mirror">
          <Icon name="refresh" /> Reconnect
        </button>
        <span className="spacer" />
        <button
          className="icon"
          onClick={toggleAudio}
          disabled={audio === "none"}
          title={audio === "none" ? "No device audio" : audio === "on" ? "Mute device audio" : "Play device audio"}
          aria-pressed={audio === "on"}
        >
          <Icon name={audio === "on" ? "sound" : "mute"} />
        </button>
        <button className="icon" onClick={() => clientRef.current?.send({ t: "rotate" })} disabled={!running} title="Rotate">
          <Icon name="rotate" />
        </button>
        <button className="icon" onClick={fullscreen} title="Full screen">
          <Icon name="fullscreen" />
        </button>
      </div>
      <div className="stage">
        <canvas
          ref={canvasRef}
          className={showCanvas ? "screen" : "screen hidden"}
          tabIndex={0}
          aria-label="Device screen. Click to tap, right-click for Back, type to send keys."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onKeyDown={(event) => onKey(event, true)}
          onKeyUp={(event) => onKey(event, false)}
          onPaste={onPaste}
          onContextMenu={(event) => event.preventDefault()}
        />
        {overlay && <div className="stage-message">{overlay}</div>}
      </div>
      <p className="hint">Click to tap · drag to swipe · right-click for Back · wheel to scroll · type while the screen has focus · Ctrl+V pastes.</p>
    </section>
  );
}
