// Small pieces of presentation logic, kept out of the components so they can be tested.
import type { Snapshot } from "./protocol";

/** Toolbar title: the device's label, plus its project when the box reports one. */
export function deviceTitle(snapshot: Snapshot | null): string {
  if (!snapshot?.device) return "";
  const identity = snapshot.identity;
  const label = identity?.label || snapshot.devices.find((d) => d.address === snapshot.device)?.label || snapshot.device;
  const project = identity?.project?.trim();
  return project && project !== label ? `${label} · ${project}` : label;
}

/** The toolbar's mirror toggle. Starting from idle is the screen's own prominent button. */
export function mirrorToggle(running: boolean): { label: string; icon: string; action: "start" | "stop"; title: string } {
  return running
    ? { label: "Stop", icon: "stop", action: "stop", title: "Stop the mirror" }
    : { label: "Start", icon: "play_mirror", action: "start", title: "Start the mirror" };
}

/** "Balanced · 960 × 540 · 25 FPS · …" shows as "Balanced" in the closed control. */
export function presetShortName(label: string, fallback: string): string {
  const head = label.split(" · ")[0]?.trim();
  return head || fallback;
}

/** The time left in a running diagnostic session, from host text such as "Diagnostic session · 29:12". */
export function sessionCountdown(status: string): string | null {
  const match = /(\d{1,2}:\d{2})\s*$/.exec(status);
  return match ? match[1] : null;
}

// ------------------------------------------------------------ stream meter --
export interface MirrorCounters {
  /** frames painted on the canvas */
  frames: number;
  /** video packets skipped (decoder behind, or waiting for a key frame) */
  dropped: number;
  /** video payload bytes received */
  bytes: number;
}

export interface StreamReading {
  fps: number;
  mbps: number;
  dropped: number;
}

/**
 * Turns the mirror's running counters into per-second rates. Each call to
 * ``sample`` compares with the previous one; the first call returns null.
 */
export class StreamMeter {
  private last: { at: number; counters: MirrorCounters } | null = null;

  sample(counters: MirrorCounters, at: number): StreamReading | null {
    const previous = this.last;
    this.last = { at, counters: { ...counters } };
    if (!previous) return null;
    const seconds = (at - previous.at) / 1000;
    if (seconds <= 0) return null;
    // A restarted mirror resets its counters; treat that as a fresh start.
    if (counters.frames < previous.counters.frames || counters.bytes < previous.counters.bytes) return null;
    return {
      fps: (counters.frames - previous.counters.frames) / seconds,
      mbps: ((counters.bytes - previous.counters.bytes) * 8) / seconds / 1_000_000,
      dropped: Math.max(0, counters.dropped - previous.counters.dropped),
    };
  }

  reset() {
    this.last = null;
  }
}

export function formatReading(width: number, height: number, reading: StreamReading | null): string {
  const parts = [width > 0 && height > 0 ? `${width}×${height}` : null];
  if (reading) {
    parts.push(`${Math.round(reading.fps)} fps`);
    parts.push(`${reading.mbps < 10 ? reading.mbps.toFixed(1) : Math.round(reading.mbps)} Mbps`);
    if (reading.dropped > 0) parts.push(`${reading.dropped} dropped`);
  }
  return parts.filter(Boolean).join(" · ");
}

// -------------------------------------------------------------- screen hint --
const HINT_KEY = "cdc.screenHintSeen";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** True once the operator has used the mirrored screen; the how-to hint then stays hidden. */
export function screenHintSeen(store: Storage | null = storage()): boolean {
  try {
    return store?.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function markScreenHintSeen(store: Storage | null = storage()): void {
  try {
    store?.setItem(HINT_KEY, "1");
  } catch {
    // Remembering the hint is a convenience only.
  }
}
