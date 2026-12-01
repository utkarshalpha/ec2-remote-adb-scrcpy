import { describe, expect, it } from "vitest";
import { KEYCODE, mapKey, META_CTRL_ON, META_SHIFT_ON, type KeyInput } from "../lib/keys";

const press = (key: string, code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods,
});

describe("mapKey", () => {
  it("sends printable characters as text", () => {
    expect(mapKey(press("a", "KeyA"))).toEqual({ kind: "text", text: "a" });
    expect(mapKey(press("A", "KeyA", { shiftKey: true }))).toEqual({ kind: "text", text: "A" });
    expect(mapKey(press("é", "Quote"))).toEqual({ kind: "text", text: "é" });
  });

  it("maps navigation and editing keys to key codes", () => {
    expect(mapKey(press("Enter", "Enter"))).toEqual({ kind: "key", code: KEYCODE.ENTER, meta: 0 });
    expect(mapKey(press("Backspace", "Backspace"))).toEqual({ kind: "key", code: KEYCODE.DEL, meta: 0 });
    expect(mapKey(press("ArrowUp", "ArrowUp"))).toEqual({ kind: "key", code: KEYCODE.DPAD_UP, meta: 0 });
    expect(mapKey(press("Escape", "Escape"))).toEqual({ kind: "key", code: KEYCODE.BACK, meta: 0 });
    expect(mapKey(press("Tab", "Tab", { shiftKey: true }))).toEqual({ kind: "key", code: KEYCODE.TAB, meta: META_SHIFT_ON });
  });

  it("sends shortcuts as key codes with their modifiers", () => {
    expect(mapKey(press("a", "KeyA", { ctrlKey: true }))).toEqual({ kind: "key", code: 29, meta: META_CTRL_ON });
    expect(mapKey(press("c", "KeyC", { ctrlKey: true }))).toEqual({ kind: "key", code: 31, meta: META_CTRL_ON });
    expect(mapKey(press("5", "Digit5", { ctrlKey: true }))).toEqual({ kind: "key", code: 12, meta: META_CTRL_ON });
  });

  it("leaves Ctrl+V to the paste event", () => {
    expect(mapKey(press("v", "KeyV", { ctrlKey: true }))).toEqual({ kind: "paste" });
  });

  it("ignores keys it has no mapping for", () => {
    expect(mapKey(press("F5", "F5"))).toBeNull();
    expect(mapKey(press("Shift", "ShiftLeft", { shiftKey: true }))).toBeNull();
  });
});
