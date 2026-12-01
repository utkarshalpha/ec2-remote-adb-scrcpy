// Keyboard input for the screen. Like scrcpy, printable characters go as text
// (so any keyboard layout types what it shows) and everything else as Android
// key codes.

export const META_SHIFT_ON = 0x1;
export const META_ALT_ON = 0x2;
export const META_CTRL_ON = 0x1000;
export const META_META_ON = 0x10000;

export const KEYCODE = {
  HOME: 3,
  BACK: 4,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  DPAD_CENTER: 23,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  TAB: 61,
  SPACE: 62,
  ENTER: 66,
  DEL: 67,
  MENU: 82,
  MEDIA_PLAY_PAUSE: 85,
  MEDIA_NEXT: 87,
  MEDIA_PREVIOUS: 88,
  PAGE_UP: 92,
  PAGE_DOWN: 93,
  ESCAPE: 111,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  VOLUME_MUTE: 164,
  APP_SWITCH: 187,
  SLEEP: 223,
  WAKEUP: 224,
} as const;

const NAMED: Record<string, number> = {
  Enter: KEYCODE.ENTER,
  NumpadEnter: KEYCODE.ENTER,
  Backspace: KEYCODE.DEL,
  Delete: KEYCODE.FORWARD_DEL,
  Tab: KEYCODE.TAB,
  Escape: KEYCODE.BACK,
  ArrowUp: KEYCODE.DPAD_UP,
  ArrowDown: KEYCODE.DPAD_DOWN,
  ArrowLeft: KEYCODE.DPAD_LEFT,
  ArrowRight: KEYCODE.DPAD_RIGHT,
  Home: KEYCODE.MOVE_HOME,
  End: KEYCODE.MOVE_END,
  PageUp: KEYCODE.PAGE_UP,
  PageDown: KEYCODE.PAGE_DOWN,
  AudioVolumeUp: KEYCODE.VOLUME_UP,
  AudioVolumeDown: KEYCODE.VOLUME_DOWN,
  AudioVolumeMute: KEYCODE.VOLUME_MUTE,
  MediaPlayPause: KEYCODE.MEDIA_PLAY_PAUSE,
  MediaTrackNext: KEYCODE.MEDIA_NEXT,
  MediaTrackPrevious: KEYCODE.MEDIA_PREVIOUS,
  ContextMenu: KEYCODE.MENU,
};

// KeyboardEvent.code for letters and digits, used when a shortcut (Ctrl+A)
// has to be sent as a key code rather than text.
function codeToKeycode(code: string): number | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return 29 + (letter[1].charCodeAt(0) - 65); // KEYCODE_A = 29
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digit) return 7 + Number(digit[1]); // KEYCODE_0 = 7
  if (code === "Space") return KEYCODE.SPACE;
  return null;
}

export interface KeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type KeyAction =
  | { kind: "key"; code: number; meta: number }
  | { kind: "text"; text: string }
  | { kind: "paste" }
  | null;

export function metaState(event: KeyInput): number {
  return (
    (event.shiftKey ? META_SHIFT_ON : 0) |
    (event.altKey ? META_ALT_ON : 0) |
    (event.ctrlKey ? META_CTRL_ON : 0) |
    (event.metaKey ? META_META_ON : 0)
  );
}

/** What a key press on the screen should send, or null to let the browser have it. */
export function mapKey(event: KeyInput): KeyAction {
  const shortcut = event.ctrlKey || event.metaKey;
  // Ctrl+V pastes this computer's clipboard through the paste event instead.
  if (shortcut && event.code === "KeyV") return { kind: "paste" };
  const named = NAMED[event.key] ?? NAMED[event.code];
  if (named !== undefined) return { kind: "key", code: named, meta: metaState(event) };
  if (shortcut || event.altKey) {
    const code = codeToKeycode(event.code);
    return code === null ? null : { kind: "key", code, meta: metaState(event) };
  }
  if (event.key.length === 1 || [...event.key].length === 1) {
    return { kind: "text", text: event.key };
  }
  return null;
}
