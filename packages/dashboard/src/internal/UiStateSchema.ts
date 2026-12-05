// The UI state that the dashboard keeps on the server (`UiState` in src/Services.ts) and in the
// browser (ui/Settings.ts). It imports only Schema and Struct, so the Worker and the UI each take
// it without the other.
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

/** The sizes a box can take, in diagram pixels. */
export const BOX_WIDTHS = { minimum: 160, maximum: 640 };
export const BOX_HEIGHTS = { minimum: 72, maximum: 800 };
/** How far a box can move from its place in the layout, in diagram pixels. */
const BOX_OFFSETS = { minimum: -100_000, maximum: 100_000 };

const within = (range: { minimum: number; maximum: number }) =>
  Schema.Finite.check(Schema.isBetween(range));

/**
 * A change of a diagram box: an offset from its place in the layout, and a size, in diagram pixels,
 * that replaces the one its texts give. `null` keeps that one.
 */
export const BoxChange = Schema.Struct({
  dx: within(BOX_OFFSETS),
  dy: within(BOX_OFFSETS),
  width: Schema.NullOr(within(BOX_WIDTHS)),
  height: Schema.NullOr(within(BOX_HEIGHTS)),
});
export type BoxChange = typeof BoxChange.Type;

/** The changes of the boxes of one stack, by box id: every stage of a stack has the same boxes. */
export const StackBoxChanges = Schema.Record(Schema.String, BoxChange);
export type StackBoxChanges = typeof StackBoxChanges.Type;

/** The changes of the boxes by stack. */
export const BoxChanges = Schema.Record(Schema.String, StackBoxChanges);
export type BoxChanges = typeof BoxChanges.Type;

/** The stack list of a person: the keys of its folded groups and the names of its open stacks. */
export const StackListState = Schema.Struct({
  foldedGroups: Schema.Array(Schema.String),
  openStacks: Schema.Array(Schema.String),
});
export type StackListState = typeof StackListState.Type;

/** The width of a desktop side pane, in CSS pixels. */
const PANE_WIDTHS = { minimum: 160, maximum: 10_000 };

/** The desktop side panes: whether the stack list is open, and the widths of both. */
export const DesktopPanes = Schema.Struct({
  leftDesktopOpen: Schema.Boolean,
  leftDesktopWidthPx: within(PANE_WIDTHS),
  rightDesktopWidthPx: within(PANE_WIDTHS),
});
export type DesktopPanes = typeof DesktopPanes.Type;

/** The panes of the layout: on a phone, the one that it shows. */
export const Pane = Schema.Literals(["left", "main", "right"]);
export type Pane = typeof Pane.Type;

export const Theme = Schema.Literals(["dark", "light"]);
export type Theme = typeof Theme.Type;

/** The names of the parts of a person's state. */
export const PartName = Schema.Literals(["stackList", "desktopPanes", "mobilePane", "theme"]);
export type PartName = typeof PartName.Type;
export const isPartName = Schema.is(PartName);

/**
 * The parts of the state of one person, each written whole on its own: a phone that writes the pane
 * it shows leaves the desktop widths as they are. A new part is its name above and its schema here.
 */
export const PersonalParts = {
  stackList: StackListState,
  desktopPanes: DesktopPanes,
  mobilePane: Pane,
  theme: Theme,
} satisfies Record<PartName, Schema.Top>;

/** The parts that a person saved; a part never saved is missing. */
export const Personal = Schema.Struct(PersonalParts).mapFields(Struct.map(Schema.optionalKey));
export type Personal = typeof Personal.Type;

/**
 * `GET /api/ui-state`: the box changes of every stack, which all callers share, and the parts of the
 * caller's own state.
 */
export const UiStateAnswer = Schema.Struct({
  boxes: BoxChanges,
  personal: Personal,
});
export type UiStateAnswer = typeof UiStateAnswer.Type;
