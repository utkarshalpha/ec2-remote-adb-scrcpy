import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { toDevice } from "../../lib/coords";
import { MirrorClient, webCodecsSupported } from "../../lib/mirror";
import { KEY_DOWN, KEY_UP, MOTION_DOWN, MOTION_MOVE, MOTION_UP, type ControlMessage } from "../../lib/protocol";
import { Icon, Spinner } from "../Icon";

export interface PictureHandle {
  start(): void;
  stop(): void;
  /** Sends over the mirror's control channel; false when no mirror is running. */
  control(messages: ControlMessage[]): boolean;
}

export interface PictureStatus {
  supported: boolean;
  running: boolean;
  /** Width over height of the frame, or the device's reported shape before the first frame. */
  aspect: number;
}

interface Props {
  deviceReady: boolean;
  /** The picture's shape before the first frame, from the device's reported size. */
  fallbackAspect: number;
  chip: string;
  autoStart: boolean;
  mirrorDetail: string;
  /** While the soft keyboard is up, taps on the picture must not take focus from it. */
  keyboardOpen: boolean;
  onKeepKeyboard(): void;
  onToast(level: string, text: string): void;
  onStatus(status: PictureStatus): void;
}

/** The device's screen, aspect-fit and never cropped, driven by touch. */
export const PhonePicture = forwardRef<PictureHandle, Props>(function PhonePicture(
  { deviceReady, fallbackAspect, chip, autoStart, mirrorDetail, keyboardOpen, onKeepKeyboard, onToast, onStatus },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clientRef = useRef<MirrorClient | null>(null);
  const pressed = useRef<"touch" | null>(null);
  const userStopped = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [state, setState] = useState<string>("stopped");
  const supported = webCodecsSupported();
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !supported) return;
    const client = new MirrorClient(canvas, {
      onState: (next, detail) => {
        setState(next);
        if (next === "failed" && detail) toastRef.current("error", detail);
      },
      onSize: (width, height) => setSize({ width, height }),
      onClipboard: (text) => {
        navigator.clipboard?.writeText(text).then(
          () => toastRef.current("info", "Copied the device clipboard to this phone."),
          () => undefined,
        );
      },
      onAudio: () => undefined,
    });
    clientRef.current = client;
    return () => {
      client.close();
      clientRef.current = null;
    };
  }, [supported]);

  const running = state === "running" || state === "starting";
  const starting = state === "starting" || (running && size.width === 0);

  const aspect = size.width > 0 && size.height > 0 ? size.width / size.height : fallbackAspect;
  useEffect(() => {
    onStatus({ supported, running, aspect });
  }, [supported, running, aspect, onStatus]);

  const start = useCallback(() => {
    userStopped.current = false;
    clientRef.current?.start();
  }, []);

  // The picture is the point of the phone layout: start it once a device answers.
  useEffect(() => {
    if (!deviceReady) {
      clientRef.current?.stop();
      setState("stopped");
      userStopped.current = false;
      return;
    }
    if (autoStart && supported && !userStopped.current && !clientRef.current?.running) clientRef.current?.start();
  }, [deviceReady, autoStart, supported]);

  useImperativeHandle(
    ref,
    () => ({
      start,
      stop: () => {
        userStopped.current = true;
        clientRef.current?.stop();
        // MirrorClient.stop() closes its own socket without reporting "stopped".
        setState("stopped");
      },
      control: (messages) => {
        const client = clientRef.current;
        if (!client?.open) return false;
        for (const message of messages) client.send(message);
        return true;
      },
    }),
    [start],
  );

  const point = (event: { clientX: number; clientY: number }, clamp: boolean) => {
    const canvas = canvasRef.current;
    const client = clientRef.current;
    if (!canvas || !client || !client.width) return null;
    return toDevice(event.clientX, event.clientY, canvas.getBoundingClientRect(), client.width, client.height, clamp);
  };

  const sendTouch = (action: number, event: React.PointerEvent) => {
    const client = clientRef.current;
    const position = point(event, action !== MOTION_DOWN);
    if (!client || !position) return false;
    client.send({ t: "touch", a: action, x: position.x, y: position.y, w: client.width, h: client.height, mouse: event.pointerType === "mouse" });
    return true;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary) return; // a second finger must not start another touch
    if (keyboardOpen) event.preventDefault();
    if (event.button !== 0) {
      if (event.button === 2) {
        clientRef.current?.send({ t: "back", a: KEY_DOWN });
        clientRef.current?.send({ t: "back", a: KEY_UP });
      }
      return;
    }
    if (sendTouch(MOTION_DOWN, event)) {
      pressed.current = "touch";
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.isPrimary && pressed.current === "touch") sendTouch(MOTION_MOVE, event);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary) return;
    if (pressed.current === "touch") sendTouch(MOTION_UP, event);
    pressed.current = null;
    if (keyboardOpen) onKeepKeyboard();
  };

  const failed = state === "failed";
  const showCanvas = running && size.width > 0;

  return (
    <div className="ph-pic">
      <canvas
        ref={canvasRef}
        className={showCanvas ? "ph-canvas" : "ph-canvas is-blank"}
        aria-label="Device screen. Tap and drag to control the device."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(event) => event.preventDefault()}
      />
      {chip && (
        <span className="ph-chip" role="status">
          <span className="dot" aria-hidden="true" />
          {chip}
        </span>
      )}
      {!showCanvas && (
        <div className="ph-pic-message">
          {!supported ? (
            <p>This browser cannot decode the device's video. Use a current Chrome, or Safari on iOS 16.4 or later.</p>
          ) : starting ? (
            <Spinner size={24} />
          ) : (
            <>
              {failed && <p>{mirrorDetail ? `The mirror stopped: ${mirrorDetail}` : "The mirror stopped."}</p>}
              <button className="ph-capsule" onClick={start} disabled={!deviceReady}>
                <Icon name={failed ? "refresh" : "play_mirror"} size={18} />
                {failed ? "Try again" : "Show the screen"}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
});
