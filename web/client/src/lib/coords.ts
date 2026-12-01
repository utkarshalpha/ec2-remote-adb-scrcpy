// The canvas keeps the device's aspect ratio inside whatever box the page
// gives it (object-fit: contain), so a click has to skip the letterbox bars
// before it becomes a device coordinate.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The part of ``box`` the picture actually covers. */
export function contentRect(box: Box, frameWidth: number, frameHeight: number): Box {
  if (frameWidth <= 0 || frameHeight <= 0 || box.width <= 0 || box.height <= 0) {
    return { left: box.left, top: box.top, width: 0, height: 0 };
  }
  const scale = Math.min(box.width / frameWidth, box.height / frameHeight);
  const width = frameWidth * scale;
  const height = frameHeight * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * Maps a page position to device pixels. Returns null outside the picture,
 * unless ``clamp`` is set (a drag that leaves the picture keeps its edge).
 */
export function toDevice(
  clientX: number,
  clientY: number,
  box: Box,
  frameWidth: number,
  frameHeight: number,
  clamp = false,
): Point | null {
  const content = contentRect(box, frameWidth, frameHeight);
  if (content.width === 0 || content.height === 0) return null;
  let rx = (clientX - content.left) / content.width;
  let ry = (clientY - content.top) / content.height;
  if (!clamp && (rx < 0 || rx > 1 || ry < 0 || ry > 1)) return null;
  rx = Math.min(1, Math.max(0, rx));
  ry = Math.min(1, Math.max(0, ry));
  return {
    x: Math.min(frameWidth - 1, Math.round(rx * frameWidth)),
    y: Math.min(frameHeight - 1, Math.round(ry * frameHeight)),
  };
}

/** Browser wheel deltas to scrcpy's scroll range (-16..16, positive = up/left). */
export function wheelToScroll(deltaX: number, deltaY: number, deltaMode: number): { dx: number; dy: number } {
  // Lines and pages are rare; treat them as roughly 40 and 800 pixels.
  const unit = deltaMode === 1 ? 40 : deltaMode === 2 ? 800 : 1;
  // "+ 0" turns -0 into 0, so a still axis reads as plain zero.
  const scale = (value: number) => Math.max(-16, Math.min(16, (-value * unit) / 100)) + 0;
  return { dx: scale(deltaX), dy: scale(deltaY) };
}
