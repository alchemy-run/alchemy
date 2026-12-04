// The stage: its name, each row that is not finished, and output URLs.
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ExternalLink, PanelLeftOpen } from "lucide";
import { isSettled } from "../src/internal/Stack/StackDiagram.ts";
import { DashboardApi } from "./DashboardApi.ts";
import { Icon } from "./Icon.ts";
import { GetStage } from "./Queries.ts";

export const SummaryBarMessage = UiSchema.TaggedEnum({
  ClickedStacks: {},
});

export const SummaryBarEvents = UiSchema.TaggedEnum({
  RequestedStacks: {},
});

const SummaryBarDef = Html.component({
  name: "SummaryBar",
  props: Schema.Struct({
    stack: Schema.String,
    stage: Schema.String,
    /** The way to the stack list while it is closed on a desktop. A phone swipes to it. */
    stacksButton: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: SummaryBarMessage,
  events: SummaryBarEvents,
  queries: {
    stage: { query: GetStage, args: ({ props }) => ({ stack: props.stack, stage: props.stage }) },
  },
});

const ControlButton = <M>(h: Html.H<M>, label: string, message: M) =>
  h.button
    .attrs({ type: "button", "aria-label": label, title: label })
    .class("p-1.5 hover:bg-muted")
    .on("click", message);

export const SummaryBarNoDeps = SummaryBarDef.make({
  init: () => ({}),
  update: {
    ClickedStacks: ($) => $.emit(SummaryBarEvents.RequestedStacks()),
  },
  view: (h) => {
    const { stack, stage } = h.props;
    const result = h.queries.stage;
    const payload = AsyncResult.isSuccess(result) ? result.value : null;
    const unfinished = (payload?.resources ?? []).filter(({ status }) => !isSettled(status));
    return h.header.class("flex items-start gap-4 border-b px-4 py-3 text-sm").children(
      // The button stays in the top right corner; the rest wraps beside it.
      h.div.class("flex min-w-0 flex-1 flex-wrap items-start gap-x-6 gap-y-2").children(
        // At least 16rem wide, so on a phone the output URLs wrap below it.
        h.div.class("min-w-[min(100%,16rem)] flex-1").children(
          h.h1
            .class("font-mono font-medium")
            .children(
              h.span
                .class("max-lines-3")
                .children(
                  stack,
                  " ",
                  h.span.class("text-muted-foreground").children("/"),
                  " ",
                  stage,
                ),
            ),
          unfinished.length > 0 &&
            h.ul
              .attr("aria-label", "Not finished")
              .class(
                "mt-1 flex flex-wrap gap-x-3 text-xs text-amber-700 [overflow-wrap:anywhere] dark:text-amber-300",
              )
              .children(
                unfinished.map(({ fqn, logicalId, status }) =>
                  h.li
                    .key(fqn)
                    .children(h.span.class("font-mono").children(logicalId), ` ${status}`),
                ),
              ),
        ),
        payload !== null &&
          payload.outputUrls.length > 0 &&
          h.ul
            .class("grid gap-0.5 text-xs")
            .attr("aria-label", "Output URLs")
            .children(
              payload.outputUrls.map((url) =>
                h.li
                  .key(url)
                  .class("flex min-w-0 items-center")
                  .children(
                    h.a
                      .attrs({ href: url, target: "_blank", rel: "noreferrer", title: url })
                      .class("inline-flex min-w-0 items-center gap-1 font-mono underline")
                      .children(
                        h.span.class("max-lines-3").children(new URL(url).host),
                        Icon(h, ExternalLink, "size-3 shrink-0"),
                      ),
                  ),
              ),
            ),
      ),
      h.props.stacksButton &&
        ControlButton(h, "Stacks", SummaryBarMessage.ClickedStacks())
          .class("shrink-0")
          .children(Icon(h, PanelLeftOpen, "size-4")),
    );
  },
});

export const SummaryBar = SummaryBarNoDeps.pipe(
  Component.provide(GetStage.layer.pipe(Layer.provide(DashboardApi.layerHttp))),
);
