import { describe, expect, it } from "vitest";
import type { Snapshot } from "../lib/protocol";
import {
  deviceTitle,
  markScreenHintSeen,
  mirrorToggle,
  presetShortName,
  screenHintSeen,
  sessionCountdown,
} from "../lib/view";

const base = {
  device: "127.0.0.1:17000",
  devices: [{ address: "127.0.0.1:17000", label: "SN2026020201140" }],
  identity: null,
} as unknown as Snapshot;

describe("deviceTitle", () => {
  it("adds the project when the box reports one", () => {
    const snapshot = { ...base, identity: { label: "SN2026020201140", project: "Showroom A" } } as unknown as Snapshot;
    expect(deviceTitle(snapshot)).toBe("SN2026020201140 · Showroom A");
  });
  it("falls back to the device list label, and is empty without a device", () => {
    expect(deviceTitle(base)).toBe("SN2026020201140");
    expect(deviceTitle({ ...base, device: null } as Snapshot)).toBe("");
    expect(deviceTitle(null)).toBe("");
  });
});

describe("mirrorToggle", () => {
  it("offers Start when idle and Stop while running", () => {
    expect(mirrorToggle(false)).toMatchObject({ label: "Start", action: "start" });
    expect(mirrorToggle(true)).toMatchObject({ label: "Stop", action: "stop", icon: "stop" });
  });
});

describe("presetShortName", () => {
  it("keeps the name before the first separator", () => {
    expect(presetShortName("Balanced · 960 × 540 · 25 FPS · 1.5 Mbps · H.264", "Balanced")).toBe("Balanced");
    expect(presetShortName("", "Custom")).toBe("Custom");
  });
});

describe("sessionCountdown", () => {
  it("reads the remaining time from the host's status text", () => {
    expect(sessionCountdown("Diagnostic session · 29:12")).toBe("29:12");
    expect(sessionCountdown("No diagnostic session")).toBeNull();
    expect(sessionCountdown("Saving diagnostic session…")).toBeNull();
  });
});

describe("screen hint", () => {
  it("is remembered once the screen has been used", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(screenHintSeen(store)).toBe(false);
    markScreenHintSeen(store);
    expect(screenHintSeen(store)).toBe(true);
  });
  it("survives storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(screenHintSeen(broken)).toBe(false);
    expect(() => markScreenHintSeen(broken)).not.toThrow();
  });
});
