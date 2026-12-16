// Full screen, turned sideways, for phones. Kept free of React so it can be tested.

type LockableOrientation = { lock?: (orientation: string) => Promise<void> };

export interface FullscreenHost {
  fullscreenEnabled: boolean;
  fullscreenElement: Element | null;
  documentElement: { requestFullscreen: (options?: FullscreenOptions) => Promise<void> };
}

/**
 * Enter full screen and lock the screen sideways. Must run inside a tap: the
 * browser refuses both otherwise. Android Chrome honours the lock only in full
 * screen, which is why the two go together; iPhone Safari supports neither on
 * a phone, so there the page asks the user to turn the phone instead.
 */
export async function goFullscreenLandscape(
  host: FullscreenHost = document,
  orientation: LockableOrientation | undefined = typeof screen === "undefined"
    ? undefined
    : (screen.orientation as unknown as LockableOrientation),
): Promise<boolean> {
  if (!host.fullscreenEnabled) return false;
  try {
    if (!host.fullscreenElement) await host.documentElement.requestFullscreen({ navigationUI: "hide" });
    await orientation?.lock?.("landscape").catch(() => undefined);
    return true;
  } catch {
    return false; // full screen is a convenience; the page works without it
  }
}

/** Taps on elements marked with this attribute handle full screen themselves. */
export const OWN_FULLSCREEN_ATTR = "data-own-fullscreen";

/**
 * Whether a tap should take the page full screen: the first tap on the page,
 * and any tap while the phone is held upright, unless the tap landed on a
 * control that toggles full screen itself.
 */
export function tapWantsFullscreen(opts: {
  firstTap: boolean;
  upright: boolean;
  alreadyFullscreen: boolean;
  onOwnControl: boolean;
}): boolean {
  if (opts.alreadyFullscreen || opts.onOwnControl) return false;
  return opts.firstTap || opts.upright;
}
