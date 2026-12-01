// Binary frames on /ws/mirror, as web/mirror.py writes them:
//
//   0x01 session       u32 width, u32 height
//   0x02 video config  raw codec config (SPS/PPS in Annex B)
//   0x03 video packet  u8 key flag, u64 pts (us), payload
//   0x04 audio config  raw codec config (OpusHead)
//   0x05 audio packet  u64 pts (us), payload
//
// All integers are big-endian.

export const TAG_SESSION = 0x01;
export const TAG_VIDEO_CONFIG = 0x02;
export const TAG_VIDEO = 0x03;
export const TAG_AUDIO_CONFIG = 0x04;
export const TAG_AUDIO = 0x05;

export type MirrorFrame =
  | { kind: "session"; width: number; height: number }
  | { kind: "video-config"; data: Uint8Array }
  | { kind: "video"; key: boolean; pts: number; data: Uint8Array }
  | { kind: "audio-config"; data: Uint8Array }
  | { kind: "audio"; pts: number; data: Uint8Array };

export class FrameError extends Error {}

function readU64(view: DataView, offset: number): number {
  // pts is in microseconds and stays well below 2^53.
  const high = view.getUint32(offset);
  const low = view.getUint32(offset + 4);
  return high * 0x1_0000_0000 + low;
}

export function parseFrame(buffer: ArrayBuffer): MirrorFrame {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 1) throw new FrameError("Empty frame");
  const view = new DataView(buffer);
  const tag = bytes[0];
  switch (tag) {
    case TAG_SESSION:
      if (bytes.length < 9) throw new FrameError("Short session frame");
      return { kind: "session", width: view.getUint32(1), height: view.getUint32(5) };
    case TAG_VIDEO_CONFIG:
      return { kind: "video-config", data: bytes.subarray(1) };
    case TAG_VIDEO:
      if (bytes.length < 10) throw new FrameError("Short video frame");
      return { kind: "video", key: bytes[1] === 1, pts: readU64(view, 2), data: bytes.subarray(10) };
    case TAG_AUDIO_CONFIG:
      return { kind: "audio-config", data: bytes.subarray(1) };
    case TAG_AUDIO:
      if (bytes.length < 9) throw new FrameError("Short audio frame");
      return { kind: "audio", pts: readU64(view, 1), data: bytes.subarray(9) };
    default:
      throw new FrameError(`Unknown frame tag 0x${tag.toString(16)}`);
  }
}

/** Joins the codec config to the key frame that follows it, as scrcpy's own client does. */
export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
