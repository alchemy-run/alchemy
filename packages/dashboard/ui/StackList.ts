// The stacks of the store as a tree of groups by the parts of their names (see StackGroups.ts),
// each with its stages under it when it is open, under the page's Refresh, theme and sign-out. The
// folded groups and the open stacks are the parent's state, which a click asks to change.
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ChevronDown,
  ChevronRight,
  GitPullRequest,
  Layers,
  LogOut,
  Moon,
  PanelLeftClose,
  RefreshCw,
  Rocket,
  Sun,
} from "lucide";
import { StackListState } from "../src/internal/UiStateSchema.ts";
import { DashboardApi } from "./DashboardApi.ts";
import { failureText } from "./FailureText.ts";
import { Icon } from "./Icon.ts";
import { answerOf, GetHealth, GetSession, GetStacks, GetStages } from "./Queries.ts";
import { DashboardRoute, stageRoute } from "./Routes.ts";
import { type StackNode, stackTree } from "./StackGroups.ts";

export const Selection = Schema.Struct({ stack: Schema.String, stage: Schema.String });
export type Selection = typeof Selection.Type;

export const StackListMessage = UiSchema.TaggedEnum({
  ClickedGroup: { group: Schema.String },
  ClickedStack: { stack: Schema.String },
  ClickedStage: {},
  ClickedDiagram: {},
  ClickedRefresh: {},
  ClickedTheme: {},
  LoadedStacks: { stacks: Schema.Array(Schema.String) },
  LoadedStages: { stack: Schema.String, stages: Schema.Array(Schema.String) },
});

export const StackListEvents = UiSchema.TaggedEnum({
  /** The first stage of the stack opened on start, which takes the place of the bare address. */
  Picked: Selection.fields,
  RequestedClose: {},
  RequestedRefresh: {},
  RequestedTheme: { dark: Schema.Boolean },
  /** The person folded a group or opened a stack: the whole next state. */
  RequestedState: { state: StackListState },
  /** The stack opened on start when the address names none of the store: a default, not an edit. */
  Revealed: { stack: Schema.String },
});

const ControlButton = <M>(h: Html.H<M>, label: string, message: M) =>
  h.button
    .attrs({ type: "button", "aria-label": label, title: label })
    .class("p-1.5 hover:bg-muted")
    .on("click", message);

const toggle = (list: ReadonlyArray<string>, item: string) =>
  list.includes(item) ? list.filter((other) => other !== item) : [...list, item];

const StackListDef = Html.component({
  name: "StackList",
  props: Schema.Struct({
    selection: Schema.NullOr(Selection),
    state: StackListState,
    /** On a desktop, the button that closes the list. A phone swipes to the diagram. */
    diagramButton: Schema.Boolean,
    dark: Schema.Boolean,
    /** The open stage is being read. */
    reading: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The stack opened on start whose first stage is picked when its stages arrive. */
    opening: Schema.NullOr(Schema.String),
    started: Schema.Boolean,
  }),
  message: StackListMessage,
  events: StackListEvents,
  // After a reload of an entry, the start runs again as on any load.
  restore: false,
  queries: {
    health: { query: GetHealth, args: () => ({}) },
    // The gate's sign-out address. Without an answer the page has no sign-out.
    session: { query: GetSession, args: () => ({}) },
    stacks: {
      query: GetStacks,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? StackListMessage.LoadedStacks({ stacks: result.value.stacks })
          : undefined,
    },
    stages: {
      queryMany: GetStages,
      // Only the open stacks that the store has: a saved name can be of a stack that is gone. And
      // the stack opened on start, which the server's state can close before its stages arrive.
      args: ({ model, props, queries }) => {
        const known = answerOf(queries.stacks)?.stacks ?? [];
        const open = props.state.openStacks.filter((stack) => known.includes(stack));
        const wanted =
          model.opening === null || open.includes(model.opening) ? open : [...open, model.opening];
        return wanted.map((stack) => ({ stack }));
      },
      onChange: (_results, changes) => {
        const change = changes.find(({ result }) => AsyncResult.isSuccess(result));
        return change === undefined || !AsyncResult.isSuccess(change.result)
          ? undefined
          : StackListMessage.LoadedStages({
              stack: change.args.stack,
              stages: change.result.value.stages,
            });
      },
    },
  },
});

const ICON = "mt-0.5 size-4 shrink-0 text-muted-foreground";

const Chevron = <M>(h: Html.H<M>, open: boolean) =>
  Icon(h, open ? ChevronDown : ChevronRight, ICON);

/** One step of indent for each level of depth: the width of a chevron and its gap. */
const STEP_PX = 20;
const insetPx = (depth: number) => 8 + depth * STEP_PX;
const indent = (depth: number) => ({ paddingLeft: `${insetPx(depth)}px` });

/** The children of the row at `depth`, with a guide line under that row's chevron. */
const GUIDE =
  "relative before:pointer-events-none before:absolute before:inset-y-0 before:left-(--guide) before:border-l";
const guide = (depth: number) => ({ "--guide": `${insetPx(depth) + 7}px` });

/** The name that Alchemy's CI guide gives the stage of a pull request. */
const PULL_REQUEST_STAGE = /^pr-\d+$/;

/** The stages of a stack at `depth`, one level under it. */
const StageList = StackListDef.fragment((h, stack: string, depth: number) => {
  const entry = h.queries.stages.get({ stack });
  if (Option.isNone(entry)) {
    return null;
  }
  const selection = h.props.selection;
  const { result } = entry.value;
  const value = answerOf(result);
  // A failed read shows only when the page has no earlier answer to keep.
  if (value === null) {
    return AsyncResult.isFailure(result)
      ? h.p
          .class("py-1 pr-8 text-xs text-destructive")
          .style(indent(depth + 1))
          .children(failureText(result))
      : null;
  }
  return h.ul
    .class("pb-1", GUIDE)
    .style(guide(depth))
    .children(
      value.stages.length === 0 &&
        h.li
          .class("py-1 pr-8 text-xs text-muted-foreground")
          .style(indent(depth + 1))
          .children("No stages"),
      value.stages.map((stage) => {
        const current = selection?.stack === stack && selection.stage === stage;
        return h.li.key(stage).children(
          // A link that the router follows in the page; the click only ends the start's pick.
          h.a
            .attrs({
              href: DashboardRoute.print(stageRoute(stack, stage)),
              "aria-current": current ? "page" : undefined,
            })
            .class(
              "flex w-full items-start gap-1 py-1 pr-2 text-left font-mono text-sm hover:bg-muted",
              current ? "bg-muted font-medium" : "text-muted-foreground",
            )
            .style(indent(depth + 1))
            .on("click", StackListMessage.ClickedStage())
            .children(
              Icon(h, PULL_REQUEST_STAGE.test(stage) ? GitPullRequest : Rocket, ICON),
              h.span.class("max-lines-3").children(stage),
            ),
        );
      }),
    );
});

/** A stack with its stages under it when it is open. Closed, it shows the selection in it. */
const StackItem = StackListDef.fragment(
  (h, openStacks: ReadonlyArray<string>, stack: string, label: string, depth: number) => {
    const open = openStacks.includes(stack);
    const current = !open && h.props.selection?.stack === stack;
    return h.li.key(`stack:${stack}`).children(
      h.button
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false", title: stack })
        .class(
          "flex w-full items-start gap-1 py-1.5 pr-2 text-left font-mono text-sm hover:bg-muted",
          current && "bg-muted font-medium",
        )
        .style(indent(depth))
        .on("click", StackListMessage.ClickedStack({ stack }))
        .children(
          Chevron(h, open),
          Icon(h, Layers, ICON),
          h.span.class("max-lines-3").children(label),
        ),
      open && StageList(h, stack, depth),
    );
  },
);

/** What the rows of the tree need from the view. */
type TreeState = {
  readonly openStacks: ReadonlyArray<string>;
  readonly foldedGroups: ReadonlyArray<string>;
};

/** A row of the tree with the rows under it. */
const TreeItem = StackListDef.fragment(
  (h, state: TreeState, node: StackNode, depth: number): ReturnType<typeof StackItem> => {
    if (node.kind === "stack") {
      return StackItem(h, state.openStacks, node.stack, node.label, depth);
    }
    const open = !state.foldedGroups.includes(node.key);
    return h.li.key(`group:${node.key}`).children(
      h.button
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
        .class(
          "flex w-full items-start gap-1 py-1.5 pr-2 text-left text-sm text-muted-foreground hover:bg-muted",
        )
        .style(indent(depth))
        .on("click", StackListMessage.ClickedGroup({ group: node.key }))
        .children(Chevron(h, open), h.span.class("max-lines-3").children(node.label)),
      open &&
        h.ul
          .class(GUIDE)
          .style(guide(depth))
          .children(node.children.map((child) => TreeItem(h, state, child, depth + 1))),
    );
  },
);

export const StackListNoDeps = StackListDef.make({
  init: () => ({
    opening: null,
    started: false,
  }),
  update: {
    ClickedGroup: ($, { group }) => {
      const { state } = $.props;
      return $.emit(
        StackListEvents.RequestedState({
          state: { ...state, foldedGroups: toggle(state.foldedGroups, group) },
        }),
      );
    },
    // A closed stack's failed stages leave the cache with their last watcher, so opening the stack
    // again fetches them again.
    ClickedStack: ($, { stack }) => {
      const { state } = $.props;
      return $.emit(
        StackListEvents.RequestedState({
          state: { ...state, openStacks: toggle(state.openStacks, stack) },
        }),
      );
    },
    ClickedStage: ($) => $.evolve({ opening: null }),
    ClickedDiagram: ($) => $.emit(StackListEvents.RequestedClose()),
    ClickedRefresh: ($) => $.emit(StackListEvents.RequestedRefresh()),
    ClickedTheme: ($) => $.emit(StackListEvents.RequestedTheme({ dark: !$.props.dark })),
    // On start, a stack of the address that the store has leaves the open stacks as they are saved.
    // Otherwise the first stack opens and its first stage is picked when its stages arrive.
    LoadedStacks: ($, { stacks }) => {
      if ($.model.started) {
        return $.model;
      }
      const wanted = $.props.selection?.stack;
      const stack = stacks[0];
      if ((wanted !== undefined && stacks.includes(wanted)) || stack === undefined) {
        return $.evolve({ started: true });
      }
      const started = $.evolve({ started: true, opening: stack });
      return $.props.state.openStacks.includes(stack)
        ? started
        : started.emit(StackListEvents.Revealed({ stack }));
    },
    LoadedStages: ($, { stack, stages }) => {
      const first = stages[0];
      return $.model.opening !== stack || first === undefined
        ? $.model
        : $.evolve({ opening: null }).emit(StackListEvents.Picked({ stack, stage: first }));
    },
  },
  view: (h) => {
    const result = h.queries.stacks;
    const stacks = answerOf(result)?.stacks ?? null;
    const health = h.queries.health;
    const version = AsyncResult.isSuccess(health) ? health.value.stateStoreVersion : null;
    // The reads that the page makes by itself do not turn the icon.
    const loading = h.props.reading || AsyncResult.isInitial(result);
    const theme = h.props.dark ? "Light theme" : "Dark theme";
    const session = h.queries.session;
    const signOut = AsyncResult.isSuccess(session) ? session.value.signOut : null;
    return h.nav
      .attr("aria-label", "Stacks")
      .class("pb-1")
      .children(
        h.div.class("sticky top-0 z-10 mb-1 flex items-center border-b bg-background").children(
          ControlButton(h, "Refresh", StackListMessage.ClickedRefresh())
            .class("disabled:opacity-50")
            .disabled(loading)
            .children(Icon(h, RefreshCw, loading ? "size-4 animate-spin" : "size-4")),
          ControlButton(h, theme, StackListMessage.ClickedTheme()).children(
            Icon(h, h.props.dark ? Sun : Moon, "size-4"),
          ),
          signOut !== null &&
            // The page's route takes every path, so a link without a target would stay in the page.
            h.a
              .attrs({ href: signOut, target: "_top", "aria-label": "Sign out", title: "Sign out" })
              .class("ml-auto p-1.5 hover:bg-muted")
              .children(Icon(h, LogOut, "size-4")),
          h.props.diagramButton &&
            ControlButton(h, "Diagram", StackListMessage.ClickedDiagram())
              .class(signOut === null && "ml-auto")
              .children(Icon(h, PanelLeftClose, "size-4")),
        ),
        stacks === null &&
          AsyncResult.isFailure(result) &&
          h.p
            .attr("role", "alert")
            .class("px-3 py-2 text-sm text-destructive")
            .children(failureText(result)),
        stacks !== null &&
          stacks.length === 0 &&
          h.p.class("px-3 py-2 text-sm text-muted-foreground").children("No stacks"),
        h.ul.children(
          stackTree(stacks ?? []).map((node) =>
            TreeItem(
              h,
              {
                openStacks: h.props.state.openStacks,
                foldedGroups: h.props.state.foldedGroups,
              },
              node,
              0,
            ),
          ),
        ),
        version !== null &&
          h.p
            .class("px-3 py-2 text-xs text-muted-foreground")
            .children(`State store version ${version}`),
      );
  },
});

export const StackList = StackListNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetHealth.layer, GetSession.layer, GetStacks.layer, GetStages.layer).pipe(
      Layer.provide(DashboardApi.layerHttp),
    ),
  ),
);
