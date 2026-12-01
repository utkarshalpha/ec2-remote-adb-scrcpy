import { forwardRef, type CSSProperties, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { toDevice, wheelToScroll } from "../lib/coords";
import { mapKey } from "../lib/keys";
import { MirrorClient, webCodecsSupported } from "../lib/mirror";
import { KEY_DOWN, KEY_UP, MOTION_DOWN, MOTION_MOVE, MOTION_UP } from "../lib/protocol";
import { formatReading, markScreenHintSeen, screenHintSeen, StreamMeter, type StreamReading } from "../lib/view";
import { Icon, Spinner } from "./Icon";

export type AudioState = "none" | "muted" | "on";

export interface MirrorStatus {
  supported: boolean;
  running: boolean;
  starting: boolean;
  audio: AudioState;
}

/** What the toolbar drives: the mirror lives here, its buttons live up there. */
export interface ScreenHandle {
  start(): void;
  stop(): void;
  rotate(): void;
  toggleAudio(): void;
  fullscreen(): void;
}

interface Props {
  deviceReady: boolean;
  mirrorState: string;
  mirrorDetail: string;
  restartToken: number;
  onToast(level: string, text: string): void;
  onStatus(status: MirrorStatus): void;
}

export const Screen = forwardRef<ScreenHandle, Props>(function Screen(
  { deviceReady, mirrorState, mirrorDetail, restartToken, onToast, onStatus },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bezelRef = useRef<HTMLDivElement>(null);
  const clientRef = useRef<MirrorClient | null>(null);
  const pressed = useRef<"touch" | "back" | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [localState, setLocalState] = useState<string>("stopped");
  const [audio, setAudio] = useState<AudioState>("none");
  const supported = webCodecsSupported();
  const [hintSeen, setHintSeen] = useState(() => screenHintSeen());
  const [reading, setReading] = useState<StreamReading | null>(null);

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

  const running = localState === "running" || localState === "starting";
  const starting = localState === "starting" || (running && size.width === 0);
  const streaming = running && !starting;

  // The readout: what this browser actually receives and paints, once a second.
  useEffect(() => {
    if (!streaming) {
      setReading(null);
      return;
    }
    const meter = new StreamMeter();
    const tick = () => {
      const client = clientRef.current;
      if (client) setReading(meter.sample(client.counters, performance.now()));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const dismissHint = useCallback(() => {
    setHintSeen((seen) => {
      if (!seen) markScreenHintSeen();
      return true;
    });
  }, []);

  useEffect(() => {
    onStatus({ supported, running, starting, audio });
  }, [supported, running, starting, audio, onStatus]);

  const start = useCallback(() => {
    clientRef.current?.start();
    canvasRef.current?.focus();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      start,
      stop: () => clientRef.current?.stop(),
      rotate: () => clientRef.current?.send({ t: "rotate" }),
      toggleAudio: () => {
        const client = clientRef.current;
        if (!client || audio === "none") return;
        const mute = audio === "on";
        void client.audio.setMuted(mute).then(() => setAudio(mute ? "muted" : "on"));
      },
      fullscreen: () => {
        const bezel = bezelRef.current;
        if (!bezel) return;
        if (document.fullscreenElement) void document.exitFullscreen();
        else void bezel.requestFullscreen?.();
      },
    }),
    [start, audio],
  );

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
    if (clientRef.current?.running) dismissHint();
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
    if (down) dismissHint();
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

  const showCanvas = running && size.width > 0;
  const failed = localState === "failed" || mirrorState === "failed";
  let message: string | null = null;
  if (!supported) {
    message = "This browser cannot decode the device's video. Use a current Chrome, Edge or Safari (WebCodecs).";
  } else if (starting || mirrorState === "starting") {
    message = "Starting the mirror…";
  } else if (failed && !running) {
    message = mirrorDetail ? `The mirror stopped: ${mirrorDetail}` : "The mirror stopped.";
  } else if (!running) {
    message = "The device is ready.";
  }

  // The bezel takes the picture's shape, so the screen fills it edge to edge.
  const aspect = size.width > 0 && size.height > 0 ? size.width / size.height : 16 / 9;

  return (
    <section className={`screen-area${deviceReady ? "" : " is-hidden"}`} aria-label="Device screen" aria-hidden={!deviceReady}>
      <div className="bezel" ref={bezelRef} style={{ "--ar": aspect } as CSSProperties}>
        <canvas
          ref={canvasRef}
          className={showCanvas ? "screen" : "screen is-blank"}
          tabIndex={deviceReady ? 0 : -1}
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
        {message && deviceReady && (
          <div className="screen-message">
            <p>{message}</p>
            {supported && !starting && (
              <button className="capsule prominent" onClick={start}>
                <Icon name={failed ? "refresh" : "play_mirror"} size={16} />
                {failed ? "Try again" : "Start mirror"}
              </button>
            )}
            {starting && <Spinner size={22} />}
          </div>
        )}
        {streaming && (
          <span className="stream-readout" role="status" aria-label={`Stream: ${formatReading(size.width, size.height, reading)}`}>
            {formatReading(size.width, size.height, reading)}
          </span>
        )}
      </div>
      {deviceReady && streaming && !hintSeen && (
        <p className="screen-hint">
          <span>
            Click to tap · drag to swipe · right-click or Esc for Back · arrows and Enter move and select · wheel to scroll ·
            Ctrl+V pastes
          </span>
          <button className="icon-button small" aria-label="Hide this tip" title="Hide this tip" onClick={dismissHint}>
            <Icon name="close" size={14} />
          </button>
        </p>
      )}
    </section>
  );
});
