import { describe, expect, it } from "vitest";
import { contentRect, toDevice, wheelToScroll } from "../lib/coords";

describe("contentRect", () => {
  it("pillarboxes a portrait device in a wide box", () => {
    const rect = contentRect({ left: 0, top: 0, width: 1000, height: 500 }, 1080, 1920);
    expect(rect.left).toBeCloseTo(359.375);
    expect(rect.top).toBeCloseTo(0);
    expect(rect.width).toBeCloseTo(281.25);
    expect(rect.height).toBeCloseTo(500);
  });

  it("letterboxes a landscape device in a tall box", () => {
    const rect = contentRect({ left: 10, top: 20, width: 400, height: 600 }, 1920, 1080);
    expect(rect.width).toBe(400);
    expect(rect.height).toBe(225);
    expect(rect.top).toBeCloseTo(20 + (600 - 225) / 2);
  });
});

describe("toDevice", () => {
  const box = { left: 100, top: 50, width: 960, height: 540 };

  it("maps corners and centre of an exact fit", () => {
    expect(toDevice(100, 50, box, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(toDevice(580, 320, box, 1920, 1080)).toEqual({ x: 960, y: 540 });
    expect(toDevice(1060, 590, box, 1920, 1080)).toEqual({ x: 1919, y: 1079 });
  });

  it("ignores clicks on the letterbox bars", () => {
    const wide = { left: 0, top: 0, width: 1000, height: 500 };
    expect(toDevice(100, 250, wide, 1080, 1920)).toBeNull();
    expect(toDevice(500, 250, wide, 1080, 1920)).toEqual({ x: 540, y: 960 });
  });

  it("clamps a drag that leaves the picture", () => {
    expect(toDevice(2000, -40, box, 1920, 1080, true)).toEqual({ x: 1919, y: 0 });
  });

  it("returns null before the size is known", () => {
    expect(toDevice(10, 10, box, 0, 0)).toBeNull();
  });
});

describe("wheelToScroll", () => {
  it("turns a downward wheel into a negative vertical scroll", () => {
    expect(wheelToScroll(0, 100, 0)).toEqual({ dx: 0, dy: -1 });
  });

  it("caps at the protocol range", () => {
    expect(wheelToScroll(-5000, 5000, 0)).toEqual({ dx: 16, dy: -16 });
  });

  it("scales line-mode deltas", () => {
    expect(wheelToScroll(0, 3, 1).dy).toBeCloseTo(-1.2);
  });
});
