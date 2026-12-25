import type { Box, Size } from '../selection/place';

// Where the paragraph button and its panel go. Pure: viewport coordinates in and out.

export const BUTTON = 24;
export const PANEL_WIDTH = 232;
/** Between the translation and what we put beside it, and inside the viewport's edges. */
const GAP = 8;

interface Point {
  x: number;
  y: number;
}

/** `max` below `min` (nothing fits): `min` wins. */
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

const boxAt = ({ x, y }: Point, w: number, h: number): Box => ({
  left: x,
  top: y,
  right: x + w,
  bottom: y + h,
});

/** Whether the button at `spot` would be under the pointer. */
export const covers = (spot: Point, { x, y }: Point): boolean =>
  overlaps(boxAt(spot, BUTTON, BUTTON), { left: x, top: y, right: x, bottom: y });

/** The viewport edge the isle rests on: the one its rectangle is closest to. */
function dockOf(isle: Box, viewport: Size): 'left' | 'right' | 'bottom' {
  const right = viewport.w - isle.right;
  const bottom = viewport.h - isle.bottom;
  if (bottom <= isle.left && bottom <= right) return 'bottom';
  return isle.left < right ? 'left' : 'right';
}

/**
 * The button's top left corner: right of `end` (the last line's end, as a rectangle), centred on
 * that line, inside the viewport. Over the isle it moves to the isle's inner side.
 */
export function placeButton(end: Box, viewport: Size, isle?: Box): Point {
  const maxX = viewport.w - GAP - BUTTON;
  const maxY = viewport.h - GAP - BUTTON;
  const spot = {
    x: clamp(end.right + GAP, GAP, maxX),
    y: clamp((end.top + end.bottom - BUTTON) / 2, GAP, maxY),
  };
  if (!isle || !overlaps(boxAt(spot, BUTTON, BUTTON), isle)) return spot;
  const dock = dockOf(isle, viewport);
  if (dock === 'bottom') spot.y = clamp(isle.top - GAP - BUTTON, GAP, maxY);
  else {
    spot.x = clamp(dock === 'left' ? isle.right + GAP : isle.left - GAP - BUTTON, GAP, maxX);
  }
  return spot;
}

/**
 * The panel, `h` tall when nothing limits it: below the translation `tr`, else above it, else
 * wherever the viewport has room (then over the translation). Its right edge lines up with the
 * button's, but it does not start left of the translation. A bottom isle is stayed above and a
 * side one stepped away from; with no room for that, the panel covers the isle.
 */
export function placePanel(
  tr: Box,
  button: Point,
  h: number,
  viewport: Size,
  isle?: Box,
): Point & { w: number; maxH: number } {
  const w = Math.min(PANEL_WIDTH, viewport.w - 2 * GAP);
  const maxX = viewport.w - GAP - w;
  let x = clamp(Math.max(tr.left, button.x + BUTTON - w), GAP, maxX);
  const dock = isle && dockOf(isle, viewport);
  let floor = viewport.h - GAP;
  if (isle && dock === 'bottom' && x < isle.right && x + w > isle.left) {
    const above = isle.top - GAP;
    if (above - h >= GAP) floor = above;
  }
  const below = tr.bottom + GAP;
  const above = Math.min(tr.top - GAP, floor) - h;
  let y: number;
  if (below + h <= floor) y = below;
  else if (above >= GAP) y = above;
  else y = clamp(below, GAP, floor - h);
  if (isle && dock !== 'bottom' && overlaps(boxAt({ x, y }, w, h), isle)) {
    const inner = dock === 'left' ? isle.right + GAP : isle.left - GAP - w;
    if (inner >= GAP && inner <= maxX) x = inner;
  }
  return { x, y, w, maxH: viewport.h - 2 * GAP };
}
