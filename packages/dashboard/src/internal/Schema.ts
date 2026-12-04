// The answers of the dashboard API (Router.ts). The Worker builds them and the browser decodes
// them with these schemas, so both sides use one shape.
import * as Schema from "effect/Schema";
import { resourceCategories } from "./ResourceType/ResourceTypeUI.ts";

const Strings = Schema.Array(Schema.String);
const Pair = Schema.Tuple([Schema.String, Schema.String]);
const Category = Schema.Literals(resourceCategories);

/** A Lucide icon drawing, as `IconNode` of ResourceType/ResourceTypeUI.ts. */
const Icon = Schema.Array(
  Schema.Tuple([Schema.String, Schema.Record(Schema.String, Schema.String)]),
);

const Dashboard = Schema.NullOr(Schema.Struct({ href: Schema.String, label: Schema.String }));

const BindingFields = {
  name: Schema.String,
  kind: Schema.String,
  icon: Icon,
  target: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
};

const Facts = Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String }));

/** Where a box is reached. A route pattern has no `href`. */
const Addresses = Schema.Array(
  Schema.Struct({ text: Schema.String, href: Schema.NullOr(Schema.String) }),
);

/** A line of what belongs to a box. An item with an `fqn` stands for that row. */
const Parts = Schema.Array(
  Schema.Struct({
    label: Schema.String,
    items: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        note: Schema.NullOr(Schema.String),
        href: Schema.NullOr(Schema.String),
        fqn: Schema.NullOr(Schema.String),
        status: Schema.NullOr(Schema.String),
      }),
    ),
  }),
);

/** The names of the variables of a row or a box, never a value. */
const Variables = Schema.Array(Schema.Struct({ name: Schema.String, secret: Schema.Boolean }));

/** The variables that hold a URL and are no secret, each with only the origin of its URL. */
const UrlVariables = Schema.Array(Schema.Struct({ name: Schema.String, origin: Schema.String }));

/**
 * A row of a stage: the allowlisted fields of its state, and `diagram`, what the diagram reads of it,
 * for a row that the diagram reads. Every URL is one that `safeUrl` keeps.
 */
export const RowRecord = Schema.Struct({
  fqn: Schema.String,
  id: Schema.NullOr(Schema.String),
  logicalId: Schema.String,
  resourceType: Schema.String,
  status: Schema.String,
  namespace: Strings,
  /** In the order of the state, which the diagram reads. */
  downstream: Strings,
  diagram: Schema.NullOr(
    Schema.Struct({
      removalPolicy: Schema.NullOr(Schema.Literals(["retain", "destroy", "protect"])),
      identity: Schema.NullOr(Schema.String),
      addresses: Addresses,
      providerName: Schema.NullOr(Schema.String),
      qualifier: Schema.NullOr(Schema.String),
      schedules: Strings,
      summary: Schema.NullOr(Schema.String),
      parts: Parts,
      variables: Variables,
      urlVariables: UrlVariables,
      facts: Facts,
      dashboard: Dashboard,
      bindings: Schema.Array(
        Schema.Struct({
          ...BindingFields,
          match: Schema.NullOr(Schema.Struct({ types: Strings, values: Schema.Array(Pair) })),
        }),
      ),
      targets: Schema.Array(Pair),
      urls: Strings,
      link: Schema.NullOr(Schema.String),
    }),
  ),
});
export type RowRecord = typeof RowRecord.Type;

/** What the dashboard shows of a stage output: the origins of its URLs. */
const OutputFields = {
  outputUrls: Strings,
};

const BoxBinding = Schema.Struct({ ...BindingFields, box: Schema.NullOr(Schema.String) });

/**
 * A box in the order it shows: its name and type, where it is reached and what starts it, its names at
 * the provider, then what belongs to it. `statuses` are those of its own rows (`rows`); a row that
 * belongs to it (`folded`) says a status that is not finished on its item in `parts`.
 */
const DiagramBox = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  typeName: Schema.String,
  qualifier: Schema.NullOr(Schema.String),
  resourceType: Schema.String,
  category: Category,
  icon: Icon,
  statuses: Strings,
  addresses: Addresses,
  schedules: Strings,
  providerNames: Strings,
  parts: Parts,
  link: Schema.NullOr(Schema.String),
  urls: Strings,
  namespace: Strings,
  rows: Strings,
  folded: Strings,
  bindings: Schema.Array(BoxBinding),
  variables: Variables,
  urlVariables: UrlVariables,
});
export type DiagramBoxPayload = typeof DiagramBox.Type;

const ResourceSummary = Schema.Struct({
  fqn: Schema.String,
  id: Schema.NullOr(Schema.String),
  logicalId: Schema.String,
  type: Schema.String,
  typeName: Schema.String,
  category: Category,
  status: Schema.String,
  namespace: Strings,
  downstream: Strings,
  upstream: Strings,
  /** The boxes that hold the row: its own box, or each box it belongs to. */
  boxes: Strings,
  facts: Facts,
  urls: Strings,
  link: Schema.NullOr(Schema.String),
  dashboard: Dashboard,
  names: Schema.Record(Schema.String, Schema.String),
  bindings: Schema.Array(BoxBinding),
});
export type ResourceSummary = typeof ResourceSummary.Type;

const StageFields = { stack: Schema.String, stage: Schema.String };

/**
 * A whole stage. `diagram` is `stageDiagram` of Stack/StackDiagram.ts as JSON: boxes and lines name
 * boxes by id and rows by fqn, and the box `from` of a line uses the box `to`. `resources` has one
 * summary for each row, in fqn order.
 */
export const StagePayload = Schema.Struct({
  ...StageFields,
  diagram: Schema.Struct({
    boxes: Schema.Array(DiagramBox),
    lines: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, labels: Strings })),
  }),
  resources: Schema.Array(ResourceSummary),
  ...OutputFields,
});
export type StagePayload = typeof StagePayload.Type;

/**
 * `GET /api/stage`: the whole stage when its rows fit in one request, else its first rows, which
 * `GET /api/stage/rows` continues after `nextAfter`.
 */
export const StageAnswer = Schema.Union([
  Schema.Struct({ complete: Schema.Literal(true), ...StagePayload.fields }),
  Schema.Struct({
    complete: Schema.Literal(false),
    ...StageFields,
    totalResources: Schema.Number,
    nextAfter: Schema.String,
    ...OutputFields,
    rows: Schema.Array(RowRecord),
  }),
]);

/** `GET /api/stage/rows`: the rows strictly after `after`. `nextAfter` is null after the last row. */
export const StageRows = Schema.Struct({
  ...StageFields,
  after: Schema.String,
  totalResources: Schema.Number,
  nextAfter: Schema.NullOr(Schema.String),
  rows: Schema.Array(RowRecord),
});

/** `GET /api/health`: 200 with the store's version, or 503 when the store cannot be read. */
export const Health = Schema.Struct({
  ok: Schema.Boolean,
  stateStoreVersion: Schema.NullOr(Schema.Number),
});

/** `GET /api/session`: the address that ends the session, or null when the gate has none. */
export const Session = Schema.Struct({ signOut: Schema.NullOr(Schema.String) });

export const Stacks = Schema.Struct({ stacks: Strings });

export const Stages = Schema.Struct({ stack: Schema.String, stages: Strings });
