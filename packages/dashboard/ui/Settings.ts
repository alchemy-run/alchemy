// What this device keeps in local storage: the theme, the panes, the stack list (folded groups and
// open stacks) and the boxes moved or resized in the diagram of each stack. The page reads them
// once, before it mounts, so the first paint shows them; the components save them with Commands.
// When the dashboard keeps a UI state on the server, its state replaces these once it answers.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Schema from "effect/Schema";
import {
  BoxChanges,
  DesktopPanes,
  Pane,
  StackListState,
  Theme,
} from "../src/internal/UiStateSchema.ts";

export { Theme } from "../src/internal/UiStateSchema.ts";

/** The key of index.html's script, which sets the theme before the first paint. */
export const THEME_KEY = "alchemy-dashboard-theme";
export const PANES_KEY = "alchemy-dashboard-panes";
export const STACK_LIST_KEY = "alchemy-dashboard-stack-list";
export const BOX_CHANGES_KEY = "alchemy-dashboard-boxes";

/** The desktop panes, and the pane that a phone shows. The theme is kept as a bare word. */
export const Panes = Schema.Struct({
  ...DesktopPanes.fields,
  // Panes saved before this field read as on the stage.
  mobilePane: Pane.pipe(Schema.withDecodingDefaultKey(Effect.succeed("main" as const))),
});
export type Panes = typeof Panes.Type;

export const DEFAULT_PANES: Panes = {
  leftDesktopOpen: true,
  leftDesktopWidthPx: 288,
  rightDesktopWidthPx: 384,
  mobilePane: "main",
};

export const Settings = Schema.Struct({
  initialTheme: Schema.NullOr(Theme),
  initialPanes: Panes,
  initialStackList: StackListState,
  initialBoxChanges: BoxChanges,
});

/**
 * The settings stored on this device. A missing or unreadable value, or storage that is off as in a
 * private window, gives the default.
 */
export const readSettings = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const theme = yield* store.get(THEME_KEY).pipe(Effect.orElseSucceed(() => undefined));
  const stored = <S extends Schema.Constraint>(key: string, schema: S) =>
    KeyValueStore.toSchemaStore(store, schema)
      .get(key)
      .pipe(Effect.orElseSucceed(() => Option.none()));
  return {
    initialTheme: Option.getOrNull(Schema.decodeUnknownOption(Theme)(theme)),
    initialPanes: Option.getOrElse(yield* stored(PANES_KEY, Panes), () => DEFAULT_PANES),
    initialStackList: Option.getOrElse(yield* stored(STACK_LIST_KEY, StackListState), () => ({
      foldedGroups: [],
      openStacks: [],
    })),
    initialBoxChanges: Option.getOrElse(yield* stored(BOX_CHANGES_KEY, BoxChanges), () => ({})),
  };
});
