// The sizes of the three panes: the stack list on the left, the
// stage in the middle, and the selected box's details on the right.
import * as Schema from "effect/Schema";

/** The layout's breakpoint: narrower than this, the panes are a carousel. */
export const PHONE = "(max-width: 767px)";

import { Pane } from "../src/internal/UiStateSchema.ts";

export { Pane };
export const Side = Schema.Literals(["left", "right"]);
export type Side = typeof Side.Type;

const SIDE_MIN_PX = 160;
const MAIN_MIN_PX = 160;
const PHONE_SIDE_PX = 320;
/** On a phone the stage peeks out beside a side pane by at least this much. */
const PHONE_PEEK_PX = 40;

/** The width of a side pane in a carousel `width` wide. */
const phoneSideWidth = (width: number) =>
  Math.max(1, Math.min(PHONE_SIDE_PX, width - PHONE_PEEK_PX));

/** The same width for CSS, which knows the carousel's width before the first paint. */
export const PHONE_SIDE_CSS = `min(${PHONE_SIDE_PX}px, 100% - ${PHONE_PEEK_PX}px)`;

/**
 * The pane a carousel `width` wide shows at the scroll position `left`: the one whose snap position
 * is nearest. The list snaps at its start, the stage at its centre and the details at their end.
 */
export function paneAt(left: number, width: number, details: boolean): Pane {
  const side = phoneSideWidth(width);
  const snaps: ReadonlyArray<readonly [Pane, number]> = [
    ["left", 0],
    ["main", side],
    ...(details ? [["right", side * 2] as const] : []),
  ];
  let nearest: readonly [Pane, number] = ["main", side];
  for (const snap of snaps) {
    if (Math.abs(snap[1] - left) < Math.abs(nearest[1] - left)) {
      nearest = snap;
    }
  }
  return nearest[0];
}

/** The bounds of a desktop side pane beside the other one, `other` wide, in a layout `width` wide. */
export const sideBounds = (width: number, other: number) => ({
  min: SIDE_MIN_PX,
  max: Math.max(SIDE_MIN_PX, width - MAIN_MIN_PX - other),
});

export const clampWidth = (value: number, bounds: { min: number; max: number }) =>
  Math.round(Math.min(Math.max(value, bounds.min), bounds.max));

/**
 * The desktop widths of the open side panes in a layout `width` wide. Saved widths that do not fit
 * shrink in proportion to what they have above the minimum, and the saved values stay as they are.
 */
export function desktopWidths(args: { left: number | null; right: number | null; width: number }) {
  const left = args.left === null ? 0 : Math.max(SIDE_MIN_PX, Math.round(args.left));
  const right = args.right === null ? 0 : Math.max(SIDE_MIN_PX, Math.round(args.right));
  const available = Math.max(0, Math.floor(args.width) - MAIN_MIN_PX);
  if (args.width <= 0 || left + right <= available) {
    return { left, right };
  }
  const leftMin = args.left === null ? 0 : SIDE_MIN_PX;
  const rightMin = args.right === null ? 0 : SIDE_MIN_PX;
  const leftExtra = left - leftMin;
  const rightExtra = right - rightMin;
  const extra = Math.max(0, available - leftMin - rightMin);
  const fittedLeft =
    leftMin + Math.round((extra * leftExtra) / Math.max(leftExtra + rightExtra, 1));
  return {
    left: fittedLeft,
    right: args.right === null ? 0 : Math.max(rightMin, available - fittedLeft),
  };
}

/** The change of a side pane's width for a key on its handle: the arrows, by more with Shift. */
export function keyResize(side: Side, key: string, shift: boolean) {
  const step = shift ? 96 : 24;
  const toRight = key === "ArrowRight" ? step : key === "ArrowLeft" ? -step : 0;
  return side === "left" ? toRight : -toRight;
}
