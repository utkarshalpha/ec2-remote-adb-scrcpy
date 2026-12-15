import { useEffect, useRef } from "react";
import { padDirection, padRelease, PAD_KEYS, PAD_REPEAT_DELAY_MS, PAD_REPEAT_EVERY_MS, type PadDirection } from "../../lib/phone";
import { Icon } from "../Icon";

/**
 * A remote's touch surface: swipe for the D-pad, tap for OK. A swipe that is
 * held keeps repeating its direction, like holding an arrow on a remote.
 */
export function TouchPad({ press, disabled, repeat }: { press(code: number): void; disabled: boolean; repeat: boolean }) {
  const gesture = useRef<{ id: number; x: number; y: number; at: number; direction: PadDirection | null } | null>(null);
  const timers = useRef<{ delay?: number; every?: number }>({});
  const pressRef = useRef(press);
  pressRef.current = press;

  const stopRepeat = () => {
    window.clearTimeout(timers.current.delay);
    window.clearInterval(timers.current.every);
    timers.current = {};
  };
  useEffect(() => stopRepeat, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now(), direction: null };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId || g.direction) return;
    const direction = padDirection(event.clientX - g.x, event.clientY - g.y);
    if (!direction) return;
    g.direction = direction;
    const code = PAD_KEYS[direction];
    pressRef.current(code);
    // Repeats only over the mirror's channel: each adb keyevent is slow and
    // would keep arriving long after the finger lifts.
    if (!repeat) return;
    timers.current.delay = window.setTimeout(() => {
      pressRef.current(code);
      timers.current.every = window.setInterval(() => pressRef.current(code), PAD_REPEAT_EVERY_MS);
    }, PAD_REPEAT_DELAY_MS);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    stopRepeat();
    gesture.current = null;
    if (event.type === "pointercancel") return;
    if (padRelease(event.clientX - g.x, event.clientY - g.y, performance.now() - g.at, g.direction !== null)) {
      pressRef.current(PAD_KEYS.ok);
    }
  };

  // Keyboard and screen-reader users get the same five keys.
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const map: Record<string, number> = {
      ArrowUp: PAD_KEYS.up,
      ArrowDown: PAD_KEYS.down,
      ArrowLeft: PAD_KEYS.left,
      ArrowRight: PAD_KEYS.right,
      Enter: PAD_KEYS.ok,
      " ": PAD_KEYS.ok,
    };
    const code = map[event.key];
    if (code && !disabled) {
      event.preventDefault();
      pressRef.current(code);
    }
  };

  return (
    <div
      className={`ph-touch${disabled ? " is-disabled" : ""}`}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label="Touch pad. Swipe to move, tap for OK. Arrow keys and Enter also work."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <span className="ph-chev up" aria-hidden="true"><Icon name="up" size={16} /></span>
      <span className="ph-chev down" aria-hidden="true"><Icon name="down" size={16} /></span>
      <span className="ph-chev left" aria-hidden="true"><Icon name="left" size={16} /></span>
      <span className="ph-chev right" aria-hidden="true"><Icon name="right" size={16} /></span>
      <span className="ph-ok" aria-hidden="true">OK</span>
    </div>
  );
}
