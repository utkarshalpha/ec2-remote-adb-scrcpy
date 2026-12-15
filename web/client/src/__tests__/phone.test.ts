import { describe, expect, it } from "vitest";
import {
  addRecent,
  KEYBOARD_FILLER,
  keyboardDiff,
  keyboardNeedsReset,
  keyPress,
  loadRecents,
  padDirection,
  padRelease,
  padRepeats,
  PAD_KEYS,
  phoneLayout,
  readFlag,
  relativeTime,
  saveRecents,
  writeFlag,
} from "../lib/phone";

const DEL = 67;
const ENTER = 66;

describe("phoneLayout", () => {
  it("uses the phone shell only for coarse pointers on small screens", () => {
    expect(phoneLayout(true, 844, 390)).toBe("landscape");
    expect(phoneLayout(true, 915, 412)).toBe("landscape");
    expect(phoneLayout(true, 390, 844)).toBe("rotate");
    expect(phoneLayout(true, 1024, 768)).toBeNull(); // tablet keeps the console
    expect(phoneLayout(true, 768, 1024)).toBeNull();
    expect(phoneLayout(false, 844, 390)).toBeNull(); // a small desktop window
    expect(phoneLayout(false, 1440, 900)).toBeNull();
  });
});

describe("touch pad", () => {
  it("turns a swipe into the D-pad direction of its longer axis", () => {
    expect(padDirection(30, 5)).toBe("right");
    expect(padDirection(-30, 12)).toBe("left");
    expect(padDirection(4, 26)).toBe("down");
    expect(padDirection(-20, -25)).toBe("up");
    expect(padDirection(15, 15)).toBeNull(); // under the threshold
    expect(PAD_KEYS.right).toBe(22);
    expect(PAD_KEYS.up).toBe(19);
    expect(PAD_KEYS.down).toBe(20);
    expect(PAD_KEYS.left).toBe(21);
  });

  it("treats a short, still touch as OK and nothing else as OK", () => {
    expect(padRelease(3, 4, 120, false)).toBe("ok");
    expect(PAD_KEYS.ok).toBe(23);
    expect(padRelease(3, 4, 450, false)).toBeNull(); // held too long
    expect(padRelease(12, 0, 100, false)).toBeNull(); // moved too far
    expect(padRelease(0, 0, 100, true)).toBeNull(); // already a swipe
  });

  it("repeats a held swipe every 150 ms after 400 ms", () => {
    expect(padRepeats(399)).toBe(0);
    expect(padRepeats(400)).toBe(1);
    expect(padRepeats(549)).toBe(1);
    expect(padRepeats(550)).toBe(2);
    expect(padRepeats(1000)).toBe(5);
  });

  it("sends a key as down then up", () => {
    expect(keyPress(4)).toEqual([
      { t: "key", a: 0, code: 4, repeat: 0, meta: 0 },
      { t: "key", a: 1, code: 4, repeat: 0, meta: 0 },
    ]);
  });
});

describe("keyboardDiff", () => {
  it("sends typed text", () => {
    expect(keyboardDiff(KEYBOARD_FILLER, KEYBOARD_FILLER + "ab")).toEqual([{ t: "text", s: "ab" }]);
  });

  it("sends one DEL per removed character, including into the filler", () => {
    expect(keyboardDiff(KEYBOARD_FILLER + "ab", KEYBOARD_FILLER + "a")).toEqual(keyPress(DEL));
    expect(keyboardDiff(KEYBOARD_FILLER, KEYBOARD_FILLER.slice(1))).toEqual(keyPress(DEL));
  });

  it("turns a line break into Enter", () => {
    expect(keyboardDiff(KEYBOARD_FILLER, KEYBOARD_FILLER + "hi\nyo")).toEqual([
      { t: "text", s: "hi" },
      ...keyPress(ENTER),
      { t: "text", s: "yo" },
    ]);
  });

  it("replaces an autocorrected word with deletes and the new word", () => {
    expect(keyboardDiff(KEYBOARD_FILLER + "teh", KEYBOARD_FILLER + "the ")).toEqual([
      ...keyPress(DEL),
      ...keyPress(DEL),
      { t: "text", s: "he " },
    ]);
  });

  it("knows when the field must go back to the filler", () => {
    expect(keyboardNeedsReset(KEYBOARD_FILLER)).toBe(false);
    expect(keyboardNeedsReset(KEYBOARD_FILLER.slice(1))).toBe(true);
    expect(keyboardNeedsReset(KEYBOARD_FILLER + "x".repeat(80))).toBe(true);
  });
});

describe("recent boxes", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it("keeps the newest five, one per port", () => {
    let list = [] as ReturnType<typeof loadRecents>;
    for (let i = 0; i < 7; i += 1) list = addRecent(list, { label: `B${i}`, project: "", port: String(17000 + i), at: i });
    expect(list.map((b) => b.port)).toEqual(["17006", "17005", "17004", "17003", "17002"]);
    list = addRecent(list, { label: "again", project: "", port: "17004", at: 9 });
    expect(list.map((b) => b.port)).toEqual(["17004", "17006", "17005", "17003", "17002"]);
  });

  it("round-trips through storage and survives storage that throws", () => {
    const store = memory();
    saveRecents([{ label: "SN1", project: "Showroom", port: "17000", at: 5 }], store);
    expect(loadRecents(store)).toEqual([{ label: "SN1", project: "Showroom", port: "17000", at: 5 }]);
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadRecents(broken)).toEqual([]);
    expect(() => saveRecents([], broken)).not.toThrow();
    expect(readFlag("x", broken)).toBe(false);
    expect(() => writeFlag("x", true, broken)).not.toThrow();
  });

  it("describes when a box was last used", () => {
    const now = 10 * 86_400_000;
    expect(relativeTime(now - 20_000, now)).toBe("just now");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(relativeTime(now - 2 * 3_600_000, now)).toBe("2 h ago");
    expect(relativeTime(now - 26 * 3_600_000, now)).toBe("yesterday");
    expect(relativeTime(now - 4 * 86_400_000, now)).toBe("4 days ago");
  });
});
