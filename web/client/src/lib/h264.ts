// WebCodecs needs an "avc1.PPCCLL" codec string. scrcpy sends SPS/PPS in
// Annex B, so the string comes from the first three bytes after the SPS
// header: profile_idc, constraint flags, level_idc.

const NAL_SPS = 7;

/** Yields each NAL unit's payload (without its start code). */
export function* annexBUnits(data: Uint8Array): Generator<Uint8Array> {
  const starts: Array<{ at: number; length: number }> = [];
  for (let i = 0; i + 2 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        starts.push({ at: i, length: 3 });
        i += 2;
      } else if (data[i + 2] === 0 && i + 3 < data.length && data[i + 3] === 1) {
        starts.push({ at: i, length: 4 });
        i += 3;
      }
    }
  }
  for (let n = 0; n < starts.length; n++) {
    const begin = starts[n].at + starts[n].length;
    const end = n + 1 < starts.length ? starts[n + 1].at : data.length;
    if (end > begin) yield data.subarray(begin, end);
  }
}

const hex = (value: number) => value.toString(16).padStart(2, "0");

export function codecStringFromConfig(config: Uint8Array): string | null {
  for (const unit of annexBUnits(config)) {
    if ((unit[0] & 0x1f) === NAL_SPS && unit.length >= 4) {
      return `avc1.${hex(unit[1])}${hex(unit[2])}${hex(unit[3])}`;
    }
  }
  return null;
}
