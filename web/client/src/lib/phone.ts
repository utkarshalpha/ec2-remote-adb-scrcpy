// Logic for the phone layout, kept free of the DOM so it can be tested.
import { KEYCODE } from "./keys";
import { KEY_DOWN, KEY_UP, type ControlMessage } from "./protocol";

// ------------------------------------------------------------------ layout --
export type PhoneLayout = "landscape" | "rotate" | null;

/**
 * A phone is a coarse pointer on a small screen: under 500 px tall when held
 * sideways, or under 600 px wide when held upright. Upright phones only get
 * the "turn your phone" screen. Everything else keeps the desktop console.
 */
export function phoneLayout(coarse: boolean, width: number, height: number): PhoneLayout {
  if (!coarse) return null;
  const landscape = width > height;
  if (landscape && height <= 500) return "landscape";
  if (!landscape && width <= 600) return "rotate";
  return null;
}

// ----------------------------------------------------------------- touch pad --
export const PAD_SWIPE_PX = 24;
export const PAD_TAP_PX = 10;
export const PAD_TAP_MS = 300;
export const PAD_REPEAT_DELAY_MS = 400;
export const PAD_REPEAT_EVERY_MS = 150;

export type PadDirection = "up" | "down" | "left" | "right";

export const PAD_KEYS: Record<PadDirection | "ok", number> = {
  up: KEYCODE.DPAD_UP,
  down: KEYCODE.DPAD_DOWN,
  left: KEYCODE.DPAD_LEFT,
  right: KEYCODE.DPAD_RIGHT,
  ok: KEYCODE.DPAD_CENTER, // the same code as the desktop remote's OK key
};

/** The direction of a drag once it passes the swipe threshold; the longer axis wins. */
export function padDirection(dx: number, dy: number, threshold = PAD_SWIPE_PX): PadDirection | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "down" : "up";
}

/** What a finger lifted from the pad means, if it never became a swipe. */
export function padRelease(dx: number, dy: number, ms: number, swiped: boolean): "ok" | null {
  if (swiped) return null;
  return Math.hypot(dx, dy) < PAD_TAP_PX && ms < PAD_TAP_MS ? "ok" : null;
}

/** How many extra presses a swipe held for ``heldMs`` has produced. */
export function padRepeats(heldMs: number): number {
  if (heldMs < PAD_REPEAT_DELAY_MS) return 0;
  return Math.floor((heldMs - PAD_REPEAT_DELAY_MS) / PAD_REPEAT_EVERY_MS) + 1;
}

/** One key press over the mirror's control channel. */
export function keyPress(code: number): ControlMessage[] {
  return [
    { t: "key", a: KEY_DOWN, code, repeat: 0, meta: 0 },
    { t: "key", a: KEY_UP, code, repeat: 0, meta: 0 },
  ];
}

// ------------------------------------------------------------- soft keyboard --
/**
 * The hidden field starts with this filler, so Backspace on an "empty" field
 * still changes its value; phone keyboards often send no usable keydown.
 */
export const KEYBOARD_FILLER = "​".repeat(8);

/**
 * What changed in the hidden field, as messages for the device: one DEL per
 * character removed after the common start, then the new text, with each line
 * break sent as Enter.
 */
export function keyboardDiff(previous: string, next: string): ControlMessage[] {
  let common = 0;
  const limit = Math.min(previous.length, next.length);
  while (common < limit && previous[common] === next[common]) common += 1;
  const messages: ControlMessage[] = [];
  for (let i = common; i < previous.length; i += 1) messages.push(...keyPress(KEYCODE.DEL));
  const added = next.slice(common).replace(/​/g, "").replace(/\r\n?/g, "\n");
  added.split("\n").forEach((chunk, index) => {
    if (index > 0) messages.push(...keyPress(KEYCODE.ENTER));
    if (chunk) messages.push({ t: "text", s: chunk });
  });
  return messages;
}

/** True when the field should go back to just the filler (never mid-composition). */
export function keyboardNeedsReset(value: string): boolean {
  return value.length < KEYBOARD_FILLER.length || !value.startsWith(KEYBOARD_FILLER) || value.length > 64;
}

// ------------------------------------------------------------- recent boxes --
export interface RecentBox {
  label: string;
  project: string;
  port: string;
  at: number;
}

const RECENT_KEY = "cdc.recentBoxes";
export const RECENT_LIMIT = 5;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Newest first, one entry per port, at most five. */
export function addRecent(list: RecentBox[], entry: RecentBox, limit = RECENT_LIMIT): RecentBox[] {
  return [entry, ...list.filter((item) => item.port !== entry.port)].slice(0, limit);
}

export function loadRecents(store: Storage | null = storage()): RecentBox[] {
  try {
    const parsed = JSON.parse(store?.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.port === "string" && typeof item.label === "string")
      .map((item) => ({ label: item.label, project: String(item.project ?? ""), port: item.port, at: Number(item.at) || 0 }))
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function saveRecents(list: RecentBox[], store: Storage | null = storage()): void {
  try {
    store?.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT)));
  } catch {
    // Recent boxes are a convenience only.
  }
}

export function relativeTime(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

// ------------------------------------------------------------ remembered flag --
export function readFlag(key: string, store: Storage | null = storage()): boolean {
  try {
    return store?.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function writeFlag(key: string, on: boolean, store: Storage | null = storage()): void {
  try {
    store?.setItem(key, on ? "1" : "0");
  } catch {
    // A remembered layout is a convenience only.
  }
}
