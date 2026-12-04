// The stack list on the left, the stage in the middle, and the selected box's details on the right.
// On a desktop the side panes resize by a drag or the arrow keys on a handle, and the list closes
// and opens. On a phone the panes are a horizontal carousel that snaps to each pane. While the page
// is visible, the open stage is read again a while after each answer. The stack list's state
// (folded groups and open stacks) and the box changes of the diagrams live here, saved on this
// device and, when the dashboard keeps a UI state, on the server.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Queue from "effect/Queue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Mount, Router, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlHead, HtmlSubscription } from "effect/ui/html";
import { StagePayload } from "../src/internal/Schema.ts";
import {
  BoxChanges,
  type DesktopPanes,
  isPartName,
  type PartName,
  Personal,
  StackBoxChanges,
  StackListState,
  UiStateAnswer,
} from "../src/internal/UiStateSchema.ts";
import { DashboardApi } from "./DashboardApi.ts";
import { Diagram, IN_PROGRESS } from "./Diagram.ts";
import { Inspector } from "./Inspector.ts";
import {
  clampWidth,
  desktopWidths,
  keyResize,
  Pane,
  paneAt,
  PHONE,
  PHONE_SIDE_CSS,
  Side,
  sideBounds,
} from "./Panes.ts";
import { GetHealth, GetStage, GetStacks, GetStages } from "./Queries.ts";
import { boxOf, DashboardRoute, stageOf, stageRoute } from "./Routes.ts";
import {
  BOX_CHANGES_KEY,
  Panes,
  PANES_KEY,
  Settings,
  STACK_LIST_KEY,
  Theme,
  THEME_KEY,
} from "./Settings.ts";
import { Selection, StackList } from "./StackList.ts";
import { SummaryBar } from "./SummaryBar.ts";

export const AppMessage = UiSchema.TaggedEnum({
  /** `entry` is the history entry's index; `pushed` is true for a new entry. */
  ChangedRoute: { route: DashboardRoute, entry: Schema.Number, pushed: Schema.Boolean },
  PickedStackList: Selection.fields,
  RequestedCloseStackList: {},
  RequestedSelectDiagram: { box: Schema.NullOr(Schema.String) },
  RequestedCloseInspector: {},
  RequestedRefreshStackList: {},
  RequestedThemeStackList: { dark: Schema.Boolean },
  RequestedStacksSummaryBar: {},
  LoadedStage: {},
  ChangedVisibility: { visible: Schema.Boolean },
  TickedStage: {},
  SucceededCheckStage: { stage: StagePayload, changed: Schema.Boolean },
  /** `stage` is the one that the page shows, which stays. */
  FailedCheckStage: { stage: Schema.NullOr(StagePayload) },
  ChangedViewport: { phone: Schema.Boolean },
  ChangedColorScheme: { dark: Schema.Boolean },
  ScrolledCarousel: { left: Schema.Number },
  ResizedLayout: { width: Schema.Number },
  PressedHandle: { side: Side, x: Schema.Number },
  MovedHandle: { x: Schema.Number },
  ReleasedHandle: {},
  PressedHandleKey: { side: Side, key: Schema.String, shift: Schema.Boolean },
  ChangedBoxesDiagram: { stack: Schema.String, changes: StackBoxChanges },
  RequestedStateStackList: { state: StackListState },
  RevealedStackList: { stack: Schema.String },
  SucceededLoadUiState: { state: UiStateAnswer },
  /** A write of `part` of the person's state is over. */
  WrotePersonal: { part: Schema.String },
  /** The dashboard keeps no UI state on the server, or it did not answer. */
  FailedLoadUiState: {},
});
type AppMessage = typeof AppMessage.Type;

/** Keeps the box changes of every stack on this device. */
export class SaveBoxChanges extends Command.Service<SaveBoxChanges>()("dashboard/SaveBoxChanges", {
  args: { changes: BoxChanges },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, BoxChanges);
      return ({ changes }) => Effect.ignore(store.set(BOX_CHANGES_KEY, changes));
    }),
  );
}

/** Keeps the stack list's state on this device. */
export class SaveStackList extends Command.Service<SaveStackList>()("dashboard/SaveStackList", {
  args: { state: StackListState },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, StackListState);
      return ({ state }) => Effect.ignore(store.set(STACK_LIST_KEY, state));
    }),
  );
}

/** Reads the UI state on the server, once, on start. */
export class LoadUiState extends Command.Service<LoadUiState>()("dashboard/LoadUiState", {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () =>
        api.uiState.pipe(
          Effect.match({
            onSuccess: (state) => AppMessage.SucceededLoadUiState({ state }),
            onFailure: () => AppMessage.FailedLoadUiState(),
          }),
        );
    }),
  );
}

/**
 * Writes the box changes of a stack to the server, one write at a time in the order of the changes.
 * A failed write changes nothing on the page.
 */
export class PutBoxChanges extends Command.Service<PutBoxChanges>()("dashboard/PutBoxChanges", {
  args: { stack: Schema.String, changes: StackBoxChanges },
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ stack, changes }) => Effect.ignore(api.putBoxes(stack, changes));
    }),
  );
}

/**
 * Writes `part` of the person's state, from `personal`, to the server. A failed write changes
 * nothing on the page; either way it answers when it is over, so the newest value can follow.
 */
export class PutPersonal extends Command.Service<PutPersonal>()("dashboard/PutPersonal", {
  args: { part: Schema.String, personal: Personal },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ part, personal }) =>
        Effect.forEach(
          Object.entries(personal).filter(([name]) => name === part),
          ([name, value]) => Effect.ignore(api.putPersonal(name, value)),
        ).pipe(Effect.as(AppMessage.WrotePersonal({ part })));
    }),
  );
}

/** Keeps the theme on this device, as the bare word that index.html's script reads. */
export class SaveTheme extends Command.Service<SaveTheme>()("dashboard/SaveTheme", {
  args: { theme: Theme },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      return ({ theme }) => Effect.ignore(store.set(THEME_KEY, theme));
    }),
  );
}

/** Keeps the desktop panes on this device. Storage can be off: they then last for this page. */
export class SavePanes extends Command.Service<SavePanes>()("dashboard/SavePanes", {
  args: { panes: Panes },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(yield* KeyValueStore.KeyValueStore, Panes);
      return ({ panes }) => Effect.ignore(store.set(PANES_KEY, panes));
    }),
  );
}

/** Fetches a stage again each time the stage is picked. */
export class ReloadStage extends Command.Service<ReloadStage>()("dashboard/ReloadStage", {
  args: Selection.fields,
  invalidates: (selection) => [GetStage.entry(selection)],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/** Refresh: the stack list, the stages of the open stacks, the store's version and the open stage. */
export class Refresh extends Command.Service<Refresh>()("dashboard/Refresh", {
  args: { selection: Schema.NullOr(Selection) },
  invalidates: ({ selection }) => [
    GetStacks,
    GetStages,
    GetHealth,
    ...(selection === null ? [] : [GetStage.entry(selection)]),
  ],
}) {
  static readonly layer = this.toLayer(() => Effect.void);
}

/**
 * Reads the open stage again. Each run writes `GetStage`, so the entry that it invalidates is never
 * fetched again: the new stage, the same object when no answer changed, which renders nothing, or
 * after a failed read the stage that the page shows.
 */
export class CheckStage extends Command.Service<CheckStage>()("dashboard/CheckStage", {
  args: Selection.fields,
  success: AppMessage,
  invalidates: (selection) => [GetStage.entry(selection)],
  writes: (message, selection) =>
    (message._tag === "SucceededCheckStage" || message._tag === "FailedCheckStage") &&
    message.stage !== null
      ? [GetStage.set(selection, message.stage)]
      : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (selection) =>
        api.stage(selection.stack, selection.stage).pipe(
          Effect.map(({ payload, changed }) =>
            AppMessage.SucceededCheckStage({ stage: payload, changed }),
          ),
          Effect.catchTag("ApiError", () =>
            Effect.map(GetStage.peek(selection), (shown) =>
              AppMessage.FailedCheckStage({
                stage: AsyncResult.isSuccess(shown) ? shown.value : null,
              }),
            ),
          ),
        );
    }),
  );
}

/** The answers in a row without a change after which the stage counts as quiet: a minute of them. */
const QUIET_READS = 30;

/**
 * The wait after an answer before the next read: 2 s while the stage changes, 10 s once it is quiet,
 * and after failed reads twice as long each time, up to 30 s.
 */
const readWait = ({ failures, quiet }: { failures: number; quiet: number }) =>
  failures > 0 ? Math.min(2000 * 2 ** failures, 30_000) : quiet < QUIET_READS ? 2000 : 10_000;

/** The width of the layout: the carousel's scroll position tells a pane only with it. */
export const TrackWidth = Mount.makeStream("TrackWidth", {}, (node: HTMLDivElement) =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver(() => Queue.offerUnsafe(queue, node.clientWidth));
        observer.observe(node);
        return observer;
      }),
      (observer) => Effect.sync(() => observer.disconnect()),
    ),
  ),
);

const paneRef = Html.ref("Pane", "section");

const AppModel = Schema.Struct({
  route: DashboardRoute,
  /** The history entry of the address, as the Router counts it. */
  entry: Schema.Number,
  /** The entries that opening a box's details pushed: closing them goes Back. */
  boxPushes: Schema.Array(Schema.Number),
  /** The saved theme; without one, the system's. */
  theme: Schema.NullOr(Theme),
  systemDark: Schema.NullOr(Schema.Boolean),
  panes: Panes,
  /** The box changes of every stack, which each diagram shows for its stack. */
  boxChanges: BoxChanges,
  stackList: StackListState,
  /**
   * Whether the server gave its UI state: from then on the writes go there too. Until then, and
   * after a failed read, the state stays in this browser only.
   */
  uiStateLoaded: Schema.Boolean,
  /**
   * What the person changed while the server's state was still on its way, which wins over it: the
   * stacks with box changes, and the parts of the person's state. Null once the server answered or
   * failed.
   */
  editedBeforeLoad: Schema.NullOr(
    Schema.Struct({ stacks: Schema.Array(Schema.String), parts: Schema.Array(Schema.String) }),
  ),
  /** The parts with a write under way, and those of them changed since, which are written next. */
  writes: Schema.Struct({
    sending: Schema.Array(Schema.String),
    waiting: Schema.Array(Schema.String),
  }),
  phone: Schema.Boolean,
  /** The layout's width, 0 until it is measured. */
  width: Schema.Number,
  resizing: Schema.NullOr(Schema.Struct({ side: Side, x: Schema.Number, width: Schema.Number })),
  /** The reads of the open stage that the page makes by itself. */
  reads: Schema.Struct({
    /** A read is under way: the next one waits for its answer. */
    reading: Schema.Boolean,
    /** The reads in a row that failed. */
    failures: Schema.Number,
    /** The answers in a row that changed nothing. */
    quiet: Schema.Number,
  }),
  hidden: Schema.Boolean,
  /** The stage was opened or refreshed: a row in progress in its next answer starts the 2 s reads. */
  awaitingStage: Schema.Boolean,
});
type AppModel = typeof AppModel.Type;

const AppDef = Html.component({
  name: "App",
  props: Schema.Struct({
    route: DashboardRoute,
    ...Settings.fields,
    initialPhone: Schema.Boolean,
  }),
  model: AppModel,
  message: AppMessage,
  // A history entry brings back only its address: the saved panes, stack list and box changes
  // stay as they are now, also after a reload.
  restore: false,
  queries: {
    stacks: { query: GetStacks, args: () => ({}) },
    stage: {
      query: GetStage,
      args: ({ model }) => stageOf(model.route) ?? undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting ? AppMessage.LoadedStage() : undefined,
    },
  },
});

/** Reads the open stage now, unless a read is under way. */
const stageRead = AppDef.update(($) => {
  const selection = stageOf($.model.route);
  return selection === null || $.model.reads.reading
    ? $.model
    : $.evolve({ reads: (reads) => ({ ...reads, reading: true }) }).run(CheckStage.make(selection));
});

/** The changes of `stack`, an own key only, such as `__proto__`; null when it has none. */
const stackChanges = (all: BoxChanges, stack: string) =>
  Object.hasOwn(all, stack) ? (all[stack] ?? null) : null;

const darkOf = ({ theme, systemDark }: { theme: Theme | null; systemDark: boolean | null }) =>
  theme === null ? systemDark : theme === "dark";

/** On a phone, scrolls the carousel to `pane` once the render that adds it is committed. */
const showPane = (pane: Pane, behavior: "smooth" | "instant") =>
  HtmlCommand.ScrollIntoView.make({
    ref: paneRef.at(pane),
    options: {
      behavior,
      block: "nearest",
      inline: pane === "left" ? "start" : pane === "main" ? "center" : "end",
    },
  }).pipe(Command.asNoop);

/** `pane`, or the stage when `pane` is the details and none are open. */
const availablePane = (pane: Pane, details: boolean): Pane =>
  pane === "right" && !details ? "main" : pane;

/** The parts of the person's state as the page holds them now. */
const personalOf = ({ stackList, panes, theme }: AppModel): Personal => ({
  stackList,
  desktopPanes: {
    leftDesktopOpen: panes.leftDesktopOpen,
    leftDesktopWidthPx: panes.leftDesktopWidthPx,
    rightDesktopWidthPx: panes.rightDesktopWidthPx,
  },
  mobilePane: panes.mobilePane,
  ...(theme === null ? {} : { theme }),
});

/**
 * Writes `part` as the page holds it now, once the server gave its state. One write of a part at a
 * time: a change during a write waits, and the write after it takes the newest value.
 */
const putPart = (part: PartName) =>
  AppDef.update(($) => {
    const { sending, waiting } = $.model.writes;
    if (!$.model.uiStateLoaded) {
      return $.model;
    }
    if (sending.includes(part)) {
      return waiting.includes(part)
        ? $.model
        : $.evolve({ writes: { sending, waiting: [...waiting, part] } });
    }
    return $.evolve({ writes: { sending: [...sending, part], waiting } }).run(
      PutPersonal.make({ part, personal: personalOf($.model) }),
    );
  });

/** The person changed `part`: it is written, and wins over a server's answer still on its way. */
const personChanged = (part: PartName) =>
  AppDef.update(($) =>
    $.combine(
      ($) =>
        $.evolve({
          editedBeforeLoad: (edited) =>
            edited === null || edited.parts.includes(part)
              ? edited
              : { ...edited, parts: [...edited.parts, part] },
        }),
      putPart(part),
    ),
  );

/** The pane a phone shows is `pane`, saved at once when it changed. */
const phonePane = (pane: Pane) =>
  AppDef.update(($) => {
    if (pane === $.model.panes.mobilePane) {
      return $.model;
    }
    const panes = { ...$.model.panes, mobilePane: pane };
    return $.combine(
      ($) => $.evolve({ panes }).run(SavePanes.make({ panes })),
      personChanged("mobilePane"),
    );
  });

/** On a phone, moves to `pane`. */
const movedTo = (pane: Pane) =>
  AppDef.update(($) =>
    $.model.phone ? $.combine(phonePane(pane)).run(showPane(pane, "smooth")) : $.model,
  );

/**
 * The person opens a box's details: a new history entry. A phone shows the details pane once the
 * address has the box.
 */
const opened = (box: string) =>
  AppDef.update(($) =>
    $.combine(
      ($) =>
        $.run(
          Router.patchSearch(DashboardRoute, $.model.route, { box }, { history: "push" }).pipe(
            Command.asNoop,
          ),
        ),
      ($) => ($.model.phone ? $.combine(phonePane("right")) : $.model),
    ),
  );

/**
 * The person closes the details: Back when opening them pushed this entry, else the same address
 * without the box in its place, as after a reload or a shared link. A phone shows the diagram.
 */
const closed = AppDef.update(($) =>
  $.combine(
    ($) =>
      $.run(
        $.model.boxPushes.includes($.model.entry)
          ? Router.Back.make({}).pipe(Command.asNoop)
          : Router.patchSearch(DashboardRoute, $.model.route, { box: undefined }).pipe(
              Command.asNoop,
            ),
      ),
    movedTo("main"),
  ),
);

/**
 * The parts of the server's answer that replace this device's, each kept here too for the next
 * first paint; undefined leaves a part as it is. A phone goes to the server's pane when it shows
 * another.
 */
const personalLoaded = (loaded: {
  readonly stackList: StackListState | undefined;
  readonly desktopPanes: DesktopPanes | undefined;
  readonly mobilePane: Pane | undefined;
  readonly theme: Theme | undefined;
}) =>
  AppDef.update(($) => {
    const { stackList, desktopPanes, mobilePane, theme } = loaded;
    const shown = $.model.panes.mobilePane;
    const pane =
      mobilePane === undefined ? shown : availablePane(mobilePane, boxOf($.model.route) !== null);
    const panes = { ...$.model.panes, ...desktopPanes, mobilePane: pane };
    return $.combine(
      ($) =>
        stackList === undefined
          ? $.model
          : $.evolve({ stackList }).run(SaveStackList.make({ state: stackList })),
      ($) =>
        desktopPanes === undefined && mobilePane === undefined
          ? $.model
          : $.evolve({ panes }).run(SavePanes.make({ panes })),
      ($) => ($.model.phone && pane !== shown ? $.run(showPane(pane, "instant")) : $.model),
      ($) =>
        theme === undefined || theme === $.model.theme
          ? $.model
          : $.evolve({ theme }).run(SaveTheme.make({ theme })),
    );
  });

/** The desktop list opens or closes, and the panes are saved. */
const leftOpened = (open: boolean) =>
  AppDef.update(($) => {
    const panes = { ...$.model.panes, leftDesktopOpen: open };
    return $.combine(
      ($) => $.evolve({ panes }).run(SavePanes.make({ panes })),
      personChanged("desktopPanes"),
    );
  });

/** The desktop widths of the side panes, as they show in the layout. */
const shownWidths = (model: AppModel) =>
  desktopWidths({
    left: model.panes.leftDesktopOpen ? model.panes.leftDesktopWidthPx : null,
    right: boxOf(model.route) === null ? null : model.panes.rightDesktopWidthPx,
    width: model.width,
  });

/** A side pane takes `width`, within its bounds. */
const resized = (side: Side, width: number) =>
  AppDef.update(($) => {
    const shown = shownWidths($.model);
    const value = clampWidth(
      width,
      sideBounds($.model.width, side === "left" ? shown.right : shown.left),
    );
    return $.evolve({
      panes: (panes) =>
        side === "left"
          ? { ...panes, leftDesktopWidthPx: value }
          : { ...panes, rightDesktopWidthPx: value },
    });
  });

const savedPanes = AppDef.update(($) =>
  $.combine(($) => $.run(SavePanes.make({ panes: $.model.panes })), personChanged("desktopPanes")),
);

const ResizeHandle = AppDef.fragment(
  (h, side: Side, size: number, bounds: { min: number; max: number }, resizing: boolean) =>
    h.div.class("relative z-30 w-0 max-md:hidden").children(
      h.div
        .attrs({
          role: "separator",
          tabindex: "0",
          "aria-orientation": "vertical",
          "aria-label": side === "left" ? "Resize the stack list" : "Resize the details",
          "aria-controls": side === "left" ? "pane-left" : "pane-right",
          "aria-valuemin": String(bounds.min),
          "aria-valuemax": String(bounds.max),
          "aria-valuenow": String(Math.round(size)),
          "data-resizing": resizing ? "" : undefined,
        })
        .class(
          "absolute inset-y-0 left-0 w-4 -translate-x-1/2 cursor-col-resize touch-none focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring",
        )
        .on(
          "pointerdown",
          ({ button, x }) => (button === 0 ? AppMessage.PressedHandle({ side, x }) : undefined),
          { capturePointer: true },
        )
        .on("pointermove", ({ x }) => (resizing ? AppMessage.MovedHandle({ x }) : undefined))
        .on("pointerup", () => (resizing ? AppMessage.ReleasedHandle() : undefined))
        .on("pointercancel", () => (resizing ? AppMessage.ReleasedHandle() : undefined))
        .on(
          "keydown",
          ({ key, shift }) =>
            keyResize(side, key, shift) === 0
              ? undefined
              : AppMessage.PressedHandleKey({ side, key, shift }),
          { preventDefault: true },
        ),
    ),
);

export const AppNoDeps = AppDef.make({
  init: ($) => {
    // The details pane is there from the first render when the address has a box.
    const pane = availablePane($.props.initialPanes.mobilePane, boxOf($.props.route) !== null);
    const model = {
      route: $.props.route,
      entry: 0,
      boxPushes: [],
      theme: $.props.initialTheme,
      systemDark: null,
      panes: { ...$.props.initialPanes, mobilePane: pane },
      boxChanges: $.props.initialBoxChanges,
      stackList: $.props.initialStackList,
      uiStateLoaded: false,
      editedBeforeLoad: { stacks: [], parts: [] },
      writes: { sending: [], waiting: [] },
      phone: $.props.initialPhone,
      width: 0,
      resizing: null,
      reads: { reading: false, failures: 0, quiet: QUIET_READS },
      hidden: false,
      awaitingStage: true,
    };
    // The page draws from this device's state at once; the server's replaces it when it answers.
    const started = $.set(model).run(LoadUiState.make());
    // A phone opens on the saved pane: the carousel would otherwise show the first one, the list.
    return $.props.initialPhone ? started.run(showPane(pane, "instant")) : started;
  },
  update: {
    // A new stage in the address, by a link, Back, Forward or the start's pick, is fetched again.
    ChangedRoute: ($, { route, entry, pushed }) => {
      const before = stageOf($.model.route);
      const after = stageOf(route);
      const boxBefore = boxOf($.model.route);
      const boxAfter = boxOf(route);
      const sameStage = after?.stack === before?.stack && after?.stage === before?.stage;
      // A push drops the entries after it; one that opened the details on the same stage is kept.
      const boxPushes = pushed
        ? [
            ...$.model.boxPushes.filter((pushedAt) => pushedAt < entry),
            ...(boxBefore === null && boxAfter !== null && sameStage ? [entry] : []),
          ]
        : $.model.boxPushes;
      const routed = AppDef.update(($) => $.evolve({ route, entry, boxPushes }));
      // Only the person moves a phone's pane: the details pane that a tap chose shows once the
      // address has its box, and a details pane that is gone falls back to the diagram.
      const pane = AppDef.update(($) => {
        if (!$.model.phone || $.model.panes.mobilePane !== "right" || boxAfter === boxBefore) {
          return $.model;
        }
        return boxAfter === null
          ? $.combine(phonePane("main")).run(showPane("main", "instant"))
          : $.run(showPane("right", "smooth"));
      });
      return after === null || sameStage
        ? $.combine(routed, pane)
        : $.combine(routed, pane, ($) =>
            $.evolve({
              awaitingStage: true,
              reads: (reads) => ({ ...reads, failures: 0, quiet: QUIET_READS }),
            }),
          ).run(ReloadStage.make(after));
    },
    // The start's pick takes the place of the bare address, so Back does not come back to it.
    PickedStackList: ($, { stack, stage }) =>
      $.run(Router.replace(DashboardRoute, stageRoute(stack, stage)).pipe(Command.asNoop)),
    RequestedCloseStackList: ($) =>
      $.model.phone ? $.combine(movedTo("main")) : $.combine(leftOpened(false)),
    RequestedStacksSummaryBar: ($) =>
      $.model.phone ? $.combine(movedTo("left")) : $.combine(leftOpened(true)),
    RequestedSelectDiagram: ($, { box }) =>
      box !== null
        ? $.combine(opened(box))
        : boxOf($.model.route) === null
          ? $.model
          : $.combine(closed),
    RequestedCloseInspector: ($) => $.combine(closed),
    RequestedRefreshStackList: ($) => {
      const selection = stageOf($.model.route);
      return $.evolve({ awaitingStage: selection !== null }).run(Refresh.make({ selection }));
    },
    // An answer that opens the stage starts the 2 s reads for a row in progress. An answer holds the
    // whole stage, so a box of the address that it does not have is gone: the address drops it.
    LoadedStage: ($) => {
      const stage = $.queries.stage;
      if (!AsyncResult.isSuccess(stage)) {
        return $.model;
      }
      const { resources, diagram } = stage.value;
      const selected = boxOf($.model.route);
      const busy =
        $.model.awaitingStage && resources.some((resource) => IN_PROGRESS.has(resource.status));
      return $.combine(
        ($) =>
          $.evolve({
            awaitingStage: false,
            reads: (reads) => (busy ? { ...reads, quiet: 0 } : reads),
          }),
        selected === null || diagram.boxes.some((box) => box.id === selected)
          ? ($) => $.model
          : ($) =>
              $.run(
                Router.patchSearch(DashboardRoute, $.model.route, { box: undefined }).pipe(
                  Command.asNoop,
                ),
              ),
      );
    },
    // A page that shows again reads at once.
    ChangedVisibility: ($, { visible }) =>
      $.combine(
        ($) => $.evolve({ hidden: !visible }),
        visible && $.model.hidden ? stageRead : ($) => $.model,
      ),
    TickedStage: ($) => $.combine(stageRead),
    SucceededCheckStage: ($, { changed }) =>
      $.evolve({
        reads: ({ quiet }) => ({ reading: false, failures: 0, quiet: changed ? 0 : quiet + 1 }),
      }),
    FailedCheckStage: ($) =>
      $.evolve({
        reads: (reads) => ({ ...reads, reading: false, failures: reads.failures + 1 }),
      }),
    RequestedThemeStackList: ($, { dark }) => {
      const theme = dark ? "dark" : "light";
      return $.combine(
        ($) => $.evolve({ theme }).run(SaveTheme.make({ theme })),
        personChanged("theme"),
      );
    },
    // A layout that becomes a phone's shows the pane that the phone showed last.
    ChangedViewport: ($, { phone }) => {
      if (!phone || $.model.phone) {
        return $.evolve({ phone });
      }
      const pane = availablePane($.model.panes.mobilePane, boxOf($.model.route) !== null);
      return $.evolve({ phone, panes: (panes) => ({ ...panes, mobilePane: pane }) }).run(
        showPane(pane, "instant"),
      );
    },
    ChangedColorScheme: ($, { dark }) => $.evolve({ systemDark: dark }),
    // The scroll position is the pane. Before the width is known it tells no pane: the first
    // alignment can scroll before the layout is measured.
    ScrolledCarousel: ($, { left }) =>
      !$.model.phone || $.model.width === 0
        ? $.model
        : $.combine(phonePane(paneAt(left, $.model.width, boxOf($.model.route) !== null))),
    ResizedLayout: ($, { width }) => $.evolve({ width }),
    PressedHandle: ($, { side, x }) => {
      const shown = shownWidths($.model);
      return $.evolve({ resizing: { side, x, width: side === "left" ? shown.left : shown.right } });
    },
    MovedHandle: ($, { x }) => {
      const resizing = $.model.resizing;
      if (resizing === null) {
        return $.model;
      }
      const moved = resizing.side === "left" ? x - resizing.x : resizing.x - x;
      return $.combine(resized(resizing.side, resizing.width + moved));
    },
    ReleasedHandle: ($) => $.combine(($) => $.evolve({ resizing: null }), savedPanes),
    PressedHandleKey: ($, { side, key, shift }) => {
      const shown = shownWidths($.model);
      const width = side === "left" ? shown.left : shown.right;
      return $.combine(resized(side, width + keyResize(side, key, shift)), savedPanes);
    },
    ChangedBoxesDiagram: ($, { stack, changes }) => {
      const boxChanges =
        Object.keys(changes).length === 0
          ? Object.fromEntries(
              Object.entries($.model.boxChanges).filter(([name]) => name !== stack),
            )
          : { ...$.model.boxChanges, [stack]: changes };
      const saved = $.evolve({
        boxChanges,
        editedBeforeLoad: (edited) =>
          edited === null ? null : { ...edited, stacks: [...edited.stacks, stack] },
      }).run(SaveBoxChanges.make({ changes: boxChanges }));
      return $.model.uiStateLoaded ? saved.run(PutBoxChanges.make({ stack, changes })) : saved;
    },
    RequestedStateStackList: ($, { state }) =>
      $.combine(
        ($) => $.evolve({ stackList: state }).run(SaveStackList.make({ state })),
        personChanged("stackList"),
      ),
    // The newest value of a part that changed during the write goes next.
    WrotePersonal: ($, { part }) => {
      const { sending, waiting } = $.model.writes;
      return isPartName(part) && waiting.includes(part)
        ? $.evolve({
            writes: { sending, waiting: waiting.filter((other) => other !== part) },
          }).run(PutPersonal.make({ part, personal: personalOf($.model) }))
        : $.evolve({
            writes: { sending: sending.filter((other) => other !== part), waiting },
          });
    },
    // The stack that opens by default on start is kept on this device only: the server's state,
    // which can answer later, wins over it.
    RevealedStackList: ($, { stack }) => {
      if ($.model.stackList.openStacks.includes(stack)) {
        return $.model;
      }
      const state = { ...$.model.stackList, openStacks: [...$.model.stackList.openStacks, stack] };
      return $.evolve({ stackList: state }).run(SaveStackList.make({ state }));
    },
    // The server's state replaces this device's, which keeps a copy for the next start. What the
    // person changed before the answer stays, and goes to the server.
    SucceededLoadUiState: ($, { state }) => {
      const edited = $.model.editedBeforeLoad ?? { stacks: [], parts: [] };
      const kept = new Set(edited.stacks);
      const boxChanges = Object.fromEntries([
        ...Object.entries(state.boxes).filter(([stack]) => !kept.has(stack)),
        ...Object.entries($.model.boxChanges).filter(([stack]) => kept.has(stack)),
      ]);
      const boxes = AppDef.update(($) =>
        $.evolve({ boxChanges, uiStateLoaded: true, editedBeforeLoad: null })
          .run(SaveBoxChanges.make({ changes: boxChanges }))
          .run(
            ...[...kept].map((stack) =>
              PutBoxChanges.make({ stack, changes: stackChanges(boxChanges, stack) ?? {} }),
            ),
          ),
      );
      const personal = state.personal;
      const taken = (part: PartName) => !edited.parts.includes(part);
      return $.combine(
        boxes,
        personalLoaded({
          stackList: taken("stackList") ? personal.stackList : undefined,
          desktopPanes: taken("desktopPanes") ? personal.desktopPanes : undefined,
          mobilePane: taken("mobilePane") ? personal.mobilePane : undefined,
          theme: taken("theme") ? personal.theme : undefined,
        }),
        ...edited.parts.filter(isPartName).map(putPart),
      );
    },
    FailedLoadUiState: ($) => $.evolve({ editedBeforeLoad: null }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(DashboardRoute, model.route, (route, location) =>
      AppMessage.ChangedRoute({
        route,
        entry: location.index,
        pushed: location.action === "push",
      }),
    ),
    HtmlSubscription.onMediaQuery(PHONE, (phone) => AppMessage.ChangedViewport({ phone })),
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      AppMessage.ChangedColorScheme({ dark }),
    ),
    HtmlSubscription.onVisibility((visible) => AppMessage.ChangedVisibility({ visible })),
    // The next read waits for the last answer, and none starts while the page is hidden.
    stageOf(model.route) !== null &&
      !model.hidden &&
      !model.reads.reading &&
      Subscription.make("stage", readWait(model.reads), (wait) =>
        Stream.fromEffect(Effect.as(Effect.sleep(wait), AppMessage.TickedStage())),
      ),
  ],
  // The theme is the class `dark` on the root element. Until the system's scheme is known, the
  // class that index.html's script set before the first paint stays as it is.
  head: ({ model }) => {
    const dark = darkOf(model);
    return dark === null ? [] : [HtmlHead.htmlClass(dark ? "dark" : [])];
  },
  view: (h, model) => {
    const selection = stageOf(model.route);
    const dark = darkOf(model) === true;
    const shown = shownWidths(model);
    const box = boxOf(model.route);
    const details = selection !== null && box !== null;
    const stacks = h.queries.stacks;
    const pane = (name: Pane) =>
      h.section.key(name).ref(paneRef.at(name)).attr("id", `pane-${name}`);
    return h.div
      .class(
        "flex h-full min-h-0 flex-1 max-md:snap-x max-md:snap-mandatory max-md:overflow-x-auto max-md:overflow-y-hidden max-md:overscroll-x-contain md:overflow-hidden [scrollbar-width:none]",
        model.resizing !== null && "cursor-col-resize select-none",
      )
      .style({
        "--side-phone": PHONE_SIDE_CSS,
        "--left": `${shown.left}px`,
        "--right": `${shown.right}px`,
      })
      .onMount(TrackWidth().pipe(Mount.map((width) => AppMessage.ResizedLayout({ width }))))
      .on("scroll", ({ left }) => AppMessage.ScrolledCarousel({ left }))
      .children(
        pane("left")
          .class(
            "h-full shrink-0 overflow-y-auto max-md:w-(--side-phone) max-md:snap-start max-md:snap-always max-md:border-r md:w-(--left)",
            model.panes.leftDesktopOpen ? "md:border-r" : "md:hidden",
          )
          .children(
            StackList(h, {
              props: {
                selection,
                state: model.stackList,
                diagramButton: !model.phone,
                dark,
                reading: model.awaitingStage,
              },
              onEmit: {
                Picked: ({ stack, stage }) => AppMessage.PickedStackList({ stack, stage }),
                RequestedClose: () => AppMessage.RequestedCloseStackList(),
                RequestedRefresh: () => AppMessage.RequestedRefreshStackList(),
                RequestedTheme: ({ dark }) => AppMessage.RequestedThemeStackList({ dark }),
                RequestedState: ({ state }) => AppMessage.RequestedStateStackList({ state }),
                Revealed: ({ stack }) => AppMessage.RevealedStackList({ stack }),
              },
            }),
          ),
        model.panes.leftDesktopOpen &&
          ResizeHandle(
            h,
            "left",
            shown.left,
            sideBounds(model.width, shown.right),
            model.resizing?.side === "left",
          ),
        pane("main")
          .class(
            "flex h-full min-h-0 min-w-0 shrink-0 flex-col max-md:w-full max-md:snap-center max-md:snap-always md:flex-1",
          )
          .children(
            h.main.class("flex h-full min-h-0 min-w-0 flex-col").children(
              selection === null
                ? h.p
                    .class("p-4 text-sm text-muted-foreground")
                    .children(
                      AsyncResult.isSuccess(stacks) && stacks.value.stacks.length === 0
                        ? "The state store holds no stacks yet."
                        : null,
                    )
                : [
                    SummaryBar(h, {
                      props: {
                        stack: selection.stack,
                        stage: selection.stage,
                        stacksButton: !model.phone && !model.panes.leftDesktopOpen,
                      },
                      onEmit: {
                        RequestedStacks: () => AppMessage.RequestedStacksSummaryBar(),
                      },
                    }),
                    h.div.class("relative flex min-h-0 flex-1").children(
                      // A new stage is a new diagram: its view and hover start over.
                      Diagram(h, {
                        key: JSON.stringify([selection.stack, selection.stage]),
                        props: {
                          ...selection,
                          selected: box,
                          boxChanges: stackChanges(model.boxChanges, selection.stack),
                        },
                        onEmit: {
                          RequestedSelect: ({ box }) => AppMessage.RequestedSelectDiagram({ box }),
                          ChangedBoxes: ({ stack, changes }) =>
                            AppMessage.ChangedBoxesDiagram({ stack, changes }),
                        },
                      }),
                    ),
                  ],
            ),
          ),
        details &&
          ResizeHandle(
            h,
            "right",
            shown.right,
            sideBounds(model.width, shown.left),
            model.resizing?.side === "right",
          ),
        details &&
          pane("right")
            .class(
              "h-full shrink-0 overflow-y-auto max-md:w-(--side-phone) max-md:snap-end max-md:snap-always max-md:border-l md:w-(--right) md:border-l",
            )
            .children(
              Inspector(h, {
                props: { ...selection, box },
                onEmit: {
                  RequestedClose: () => AppMessage.RequestedCloseInspector(),
                },
              }),
            ),
      );
  },
});

export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetStacks.layer,
      GetStage.layer,
      ReloadStage.layer,
      Refresh.layer,
      CheckStage.layer,
      SaveTheme.layer,
      SavePanes.layer,
      SaveBoxChanges.layer,
      SaveStackList.layer,
      LoadUiState.layer,
      PutBoxChanges.layer,
      PutPersonal.layer,
    ).pipe(Layer.provide(DashboardApi.layerHttp)),
  ),
);
