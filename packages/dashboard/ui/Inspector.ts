// The details of a box: its status, its URLs, the boxes it uses and that use it, its bindings, its
// variables by name, and its resources. Escape closes it.
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { X } from "lucide";
import type { ResourceSummary } from "../src/internal/Schema.ts";
import { DashboardApi } from "./DashboardApi.ts";
import { Icon } from "./Icon.ts";
import { IsometricIcon } from "./IsometricIcon.ts";
import { boxResources, boxTypeText } from "./Layout.ts";
import { GetStage } from "./Queries.ts";
import { boxHref } from "./Routes.ts";

export const InspectorMessage = UiSchema.TaggedEnum({
  ClickedClose: {},
  PressedEscape: {},
});

export const InspectorEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
});

const InspectorDef = Html.component({
  name: "Inspector",
  props: Schema.Struct({
    stack: Schema.String,
    stage: Schema.String,
    box: Schema.String,
  }),
  model: Schema.Struct({}),
  message: InspectorMessage,
  events: InspectorEvents,
  queries: {
    stage: { query: GetStage, args: ({ props }) => ({ stack: props.stack, stage: props.stage }) },
  },
});

const Section = <M>(h: Html.H<M>, title: string) =>
  h.section
    .class("border-t px-4 py-3")
    .children(h.h3.class("mb-1.5 text-xs font-medium text-muted-foreground").children(title));

/** One resource of a box: the allowlisted fields of its state row. */
const Resource = <M>(h: Html.H<M>, resource: ResourceSummary) => {
  const rows: ReadonlyArray<{ label: string; value: string; mono: boolean }> = [
    { label: "Status", value: resource.status, mono: false },
    { label: "Fqn", value: resource.fqn, mono: true },
    ...(resource.id === null ? [] : [{ label: "Id", value: resource.id, mono: true }]),
    ...(resource.namespace.length === 0
      ? []
      : [{ label: "Namespace", value: resource.namespace.join(" / "), mono: false }]),
    ...resource.facts.map(({ label, value }) => ({ label, value, mono: false })),
    ...Object.entries(resource.names).map(([label, value]) => ({ label, value, mono: true })),
  ];
  const dashboard = resource.dashboard;
  return h.li
    .key(resource.fqn)
    .class("grid gap-1")
    .children(
      h.p
        .class("text-xs")
        .children(
          h.span.class("font-mono font-medium break-all").children(resource.logicalId),
          " ",
          h.span.class("text-muted-foreground").children(resource.typeName),
        ),
      h.dl.class("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs").children(
        rows.flatMap(({ label, value, mono }) => [
          h.dt.key(`dt:${label}`).class("text-muted-foreground").children(label),
          h.dd
            .key(`dd:${label}`)
            .class("break-words")
            .children(mono ? h.span.class("font-mono break-all").children(value) : value),
        ]),
        dashboard !== null && [
          h.dt.key("dt:Dashboard").class("text-muted-foreground").children("Dashboard"),
          h.dd
            .key("dd:Dashboard")
            .class("break-words")
            .children(
              h.a
                .attrs({ href: dashboard.href, target: "_blank", rel: "noreferrer" })
                .class("underline")
                .children(dashboard.label),
            ),
        ],
      ),
    );
};

export const InspectorNoDeps = InspectorDef.make({
  init: () => ({}),
  update: {
    ClickedClose: ($) => $.emit(InspectorEvents.RequestedClose()),
    PressedEscape: ($) => $.emit(InspectorEvents.RequestedClose()),
  },
  // Escape closes the details from anywhere on the page, not only from inside them.
  subscriptions: () => [
    HtmlSubscription.onDocument("keydown", ({ key }) =>
      key === "Escape" ? InspectorMessage.PressedEscape() : undefined,
    ),
  ],
  view: (h) => {
    const stage = h.queries.stage;
    if (!AsyncResult.isSuccess(stage)) {
      return h.text("");
    }
    const payload = stage.value;
    const { boxes, lines } = payload.diagram;
    const box = boxes.find((candidate) => candidate.id === h.props.box);
    if (box === undefined) {
      return h.text("");
    }
    const nameOf = new Map(boxes.map((other) => [other.id, other.name]));
    const resources = boxResources(payload, box);
    const groups = [
      {
        title: "Uses",
        list: lines.flatMap(({ from, to, labels }) =>
          from === box.id ? [{ other: to, labels }] : [],
        ),
      },
      {
        title: "Used by",
        list: lines.flatMap(({ from, to, labels }) =>
          to === box.id ? [{ other: from, labels }] : [],
        ),
      },
    ];
    const originOf = new Map(box.urlVariables.map(({ name, origin }) => [name, origin]));
    const BoxLink = (other: string, className: string) =>
      h.a
        .attr("href", boxHref(h.props.stack, h.props.stage, other))
        .class(className)
        .children(nameOf.get(other) ?? "");
    return h.aside.attr("aria-label", `${box.name} details`).children(
      h.div.class("flex items-start gap-3 px-4 py-3").children(
        IsometricIcon(h, {
          resourceType: box.resourceType,
          category: box.category,
          icon: box.icon,
          id: "iso-details",
        }),
        h.div
          .class("min-w-0 flex-1")
          .children(
            h.h2
              .class("font-mono text-sm font-medium")
              .children(h.span.class("max-lines-3").children(box.name)),
            h.p.class("text-xs text-muted-foreground").children(boxTypeText(box)),
          ),
        h.button
          .attrs({ type: "button", "aria-label": "Close", title: "Close" })
          .class("p-1 hover:bg-muted")
          .on("click", InspectorMessage.ClickedClose())
          .children(Icon(h, X, "size-4")),
      ),
      Section(h, "Status").children(h.p.class("text-xs").children(box.statuses.join(", "))),
      box.urls.length > 0 &&
        Section(h, "URLs").children(
          h.ul
            .class("grid gap-0.5 text-xs")
            .children(
              box.urls.map((url) =>
                h.li
                  .key(url)
                  .children(
                    h.a
                      .attrs({ href: url, target: "_blank", rel: "noreferrer" })
                      .class("font-mono break-all underline")
                      .children(url),
                  ),
              ),
            ),
        ),
      groups.map(({ title, list }) =>
        list.length === 0
          ? null
          : Section(h, title).children(
              h.ul
                .class("grid gap-0.5 text-xs")
                .children(
                  list.map(({ other, labels }) =>
                    h.li
                      .key(other)
                      .children(
                        BoxLink(other, "text-left font-mono underline [overflow-wrap:anywhere]"),
                        labels.length > 0 &&
                          h.span.class("text-muted-foreground").children(` (${labels.join(", ")})`),
                      ),
                  ),
                ),
            ),
      ),
      box.bindings.length > 0 &&
        Section(h, "Bindings").children(
          h.ul.class("grid gap-0.5 text-xs").children(
            box.bindings.map((binding) =>
              h.li
                .key(binding.name)
                .class("flex min-w-0 items-start gap-2")
                .children(
                  Icon(h, binding.icon, "mt-px size-3.5 shrink-0 text-muted-foreground"),
                  // The whole text, on as many lines as it needs.
                  h.span
                    .class("min-w-0 flex-1 [overflow-wrap:anywhere]")
                    .children(
                      h.span.class("font-mono").children(binding.name),
                      h.span
                        .class("text-muted-foreground")
                        .children(
                          ` ${binding.kind}`,
                          binding.target !== null &&
                            binding.target !== binding.name &&
                            h.span.class("font-mono").children(` ${binding.target}`),
                          binding.detail !== null && ` ${binding.detail}`,
                        ),
                    ),
                  binding.box !== null &&
                    BoxLink(
                      binding.box,
                      "max-w-[50%] text-right font-mono underline [overflow-wrap:anywhere]",
                    ),
                ),
            ),
          ),
        ),
      box.variables.length > 0 &&
        Section(h, "Variables").children(
          h.ul.class("grid gap-0.5 text-xs").children(
            box.variables.map(({ name, secret }) => {
              const origin = originOf.get(name);
              return h.li
                .key(name)
                .class("[overflow-wrap:anywhere]")
                .children(
                  h.span.class("font-mono").children(name),
                  secret && h.span.class("text-muted-foreground").children(" secret"),
                  origin !== undefined && [
                    " ",
                    h.a
                      .attrs({ href: origin, target: "_blank", rel: "noreferrer" })
                      .class("underline")
                      .children(new URL(origin).host),
                  ],
                );
            }),
          ),
        ),
      Section(h, resources.length === 1 ? "Resource" : `Resources (${resources.length})`).children(
        h.ul.class("grid gap-3").children(resources.map((resource) => Resource(h, resource))),
      ),
    );
  },
});

export const Inspector = InspectorNoDeps.pipe(
  Component.provide(GetStage.layer.pipe(Layer.provide(DashboardApi.layerHttp))),
);
