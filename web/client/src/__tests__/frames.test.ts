import { describe, expect, it } from "vitest";
import { concatBytes, FrameError, parseFrame } from "../lib/frames";
import { annexBUnits, codecStringFromConfig } from "../lib/h264";

function frame(...parts: number[][]): ArrayBuffer {
  return new Uint8Array(parts.flat()).buffer;
}

// Big-endian u64 the way struct.pack(">Q") writes it.
function u64(value: number): number[] {
  const high = Math.floor(value / 0x1_0000_0000);
  const low = value >>> 0;
  return [high >>> 24, (high >>> 16) & 255, (high >>> 8) & 255, high & 255,
    low >>> 24, (low >>> 16) & 255, (low >>> 8) & 255, low & 255];
}

describe("parseFrame", () => {
  it("reads the session size", () => {
    // struct.pack(">BII", 1, 1920, 1080)
    expect(parseFrame(frame([1, 0, 0, 7, 128, 0, 0, 4, 56]))).toEqual({ kind: "session", width: 1920, height: 1080 });
  });

  it("reads a key video packet with a large pts", () => {
    const pts = 5_000_000_123; // above 2^32
    const parsed = parseFrame(frame([3, 1], u64(pts), [0, 0, 0, 1, 0x65]));
    expect(parsed.kind).toBe("video");
    if (parsed.kind !== "video") return;
    expect(parsed.key).toBe(true);
    expect(parsed.pts).toBe(pts);
    expect(Array.from(parsed.data)).toEqual([0, 0, 0, 1, 0x65]);
  });

  it("reads a delta video packet", () => {
    const parsed = parseFrame(frame([3, 0], u64(42), [9]));
    expect(parsed).toMatchObject({ kind: "video", key: false, pts: 42 });
  });

  it("reads configs and audio", () => {
    expect(parseFrame(frame([2, 0, 0, 0, 1, 0x67]))).toMatchObject({ kind: "video-config" });
    expect(parseFrame(frame([4, 0x4f, 0x70]))).toMatchObject({ kind: "audio-config" });
    const audio = parseFrame(frame([5], u64(960), [1, 2, 3]));
    expect(audio).toMatchObject({ kind: "audio", pts: 960 });
    if (audio.kind === "audio") expect(Array.from(audio.data)).toEqual([1, 2, 3]);
  });

  it("rejects short and unknown frames", () => {
    expect(() => parseFrame(frame([1, 0, 0]))).toThrow(FrameError);
    expect(() => parseFrame(frame([3, 1, 0]))).toThrow(FrameError);
    expect(() => parseFrame(frame([9]))).toThrow(FrameError);
    expect(() => parseFrame(new ArrayBuffer(0))).toThrow(FrameError);
  });

  it("joins config and key frame", () => {
    expect(Array.from(concatBytes(new Uint8Array([1, 2]), new Uint8Array([3])))).toEqual([1, 2, 3]);
  });
});

describe("H.264 config", () => {
  // SPS (High, level 4.0) then PPS, with 4- and 3-byte start codes.
  const config = new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80]);

  it("splits Annex B units", () => {
    const units = [...annexBUnits(config)].map((unit) => unit[0]);
    expect(units).toEqual([0x67, 0x68]);
  });

  it("builds the avc1 codec string from the SPS", () => {
    expect(codecStringFromConfig(config)).toBe("avc1.640028");
  });

  it("returns null without an SPS", () => {
    expect(codecStringFromConfig(new Uint8Array([0, 0, 1, 0x68, 1]))).toBeNull();
  });
});
