import { describe, expect, it, vi } from "vitest";
import { goFullscreenLandscape, tapWantsFullscreen, type FullscreenHost } from "../lib/fullscreen";

function host(enabled = true, already = false) {
  const requestFullscreen = vi.fn(async () => undefined);
  const h: FullscreenHost = {
    fullscreenEnabled: enabled,
    fullscreenElement: already ? ({} as Element) : null,
    documentElement: { requestFullscreen },
  };
  return { h, requestFullscreen };
}

describe("tapWantsFullscreen", () => {
  const base = { firstTap: false, upright: false, alreadyFullscreen: false, onOwnControl: false };
  it("goes full screen on the first tap", () => {
    expect(tapWantsFullscreen({ ...base, firstTap: true })).toBe(true);
  });
  it("goes full screen on any tap while the phone is upright", () => {
    expect(tapWantsFullscreen({ ...base, upright: true })).toBe(true);
  });
  it("leaves later sideways taps alone, so leaving full screen sticks", () => {
    expect(tapWantsFullscreen(base)).toBe(false);
  });
  it("does nothing when already full screen or on the full-screen button", () => {
    expect(tapWantsFullscreen({ ...base, firstTap: true, alreadyFullscreen: true })).toBe(false);
    expect(tapWantsFullscreen({ ...base, firstTap: true, onOwnControl: true })).toBe(false);
  });
});

describe("goFullscreenLandscape", () => {
  it("enters full screen, then locks the screen sideways", async () => {
    const { h, requestFullscreen } = host();
    const lock = vi.fn(async () => undefined);
    expect(await goFullscreenLandscape(h, { lock })).toBe(true);
    expect(requestFullscreen).toHaveBeenCalledOnce();
    expect(lock).toHaveBeenCalledWith("landscape");
  });
  it("does nothing where full screen is not available (iPhone)", async () => {
    const { h, requestFullscreen } = host(false);
    expect(await goFullscreenLandscape(h, { lock: vi.fn() })).toBe(false);
    expect(requestFullscreen).not.toHaveBeenCalled();
  });
  it("still works when the browser refuses the lock", async () => {
    const { h } = host();
    const lock = vi.fn(async () => {
      throw new Error("NotSupportedError");
    });
    expect(await goFullscreenLandscape(h, { lock })).toBe(true);
  });
  it("reports failure instead of throwing when full screen is refused", async () => {
    const h: FullscreenHost = {
      fullscreenEnabled: true,
      fullscreenElement: null,
      documentElement: { requestFullscreen: async () => Promise.reject(new Error("no gesture")) },
    };
    expect(await goFullscreenLandscape(h, undefined)).toBe(false);
  });
});
