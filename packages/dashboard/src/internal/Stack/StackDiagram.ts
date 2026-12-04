import * as Schema from "effect/Schema";
import {
  resourceTypeUI,
  type IconNode,
  type ResourceCategory,
} from "../ResourceType/ResourceTypeUI.ts";
import { asRecord, list, readString } from "./Json.ts";
import {
  diagramItem,
  readResource,
  resourceCategory,
  type DiagramAddress,
  type DiagramPart,
} from "./ResourceFacts.ts";
import {
  rowVariables,
  targetFields,
  workerBindings,
  type WorkerBinding,
} from "./WorkerBindings.ts";

export {
  cronInWords,
  type DiagramAddress,
  type DiagramItem,
  type DiagramPart,
  type ResourceFact,
} from "./ResourceFacts.ts";

/** A row of a stage as the state store holds it: its fqn and its state, parsed from JSON. */
export interface StateRow {
  readonly fqn: string;
  readonly state: unknown;
}

/**
 * The fields of an Alchemy state row that every row has, as in `alchemy/State/ResourceState`.
 * `downstream` lists the fqns of the rows that depend on this row. `attr`, `props`, `bindings` and
 * `namespace` are read field by field, because their shape depends on the resource type.
 */
const isStateRow = Schema.is(
  Schema.Struct({
    logicalId: Schema.String,
    resourceType: Schema.String,
    status: Schema.String,
    downstream: Schema.Array(Schema.String),
  }),
);

/** Categories of the resources that get a box. Each other row belongs to the boxes it connects to. */
const BOX_CATEGORIES = new Set<ResourceCategory>([
  "compute",
  "storage",
  "database",
  "queue",
  "ai",
  "media",
  "cdn",
]);

/** What Alchemy does with a resource when its stack is destroyed: `alchemy/RemovalPolicy`. */
const REMOVAL_POLICIES = ["retain", "destroy", "protect"] as const;

const SETTLED = new Set(["created", "updated"]);

/** Whether `status` is one that Alchemy writes to a row after its last apply finished. */
export const isSettled = (status: string) => SETTLED.has(status);

/**
 * The namespace ids of a state row from the stack root. Alchemy writes the namespace of a row as a
 * chain from the innermost id (`alchemy/Namespace`), such as
 * `{ "Id": "Inbox", "Parent": { "Id": "Mail/Shared" } }` for `["Mail/Shared", "Inbox"]`, and a row
 * at the stack root has no `namespace`.
 */
export function namespaceOf(node: unknown): string[] {
  const record = asRecord(node);
  const id = readString(record, "Id");
  return id === undefined ? [] : [...namespaceOf(record["Parent"]), id];
}

/**
 * What the diagram shows of a row. Alchemy state holds secrets in clear text, such as the value of
 * an `Alchemy.Random` or a plain text binding, so a row keeps only these fields and never its whole
 * `attr` or `props`. Null for a row without the fields of `isStateRow`, which no diagram shows.
 */
export function readStateRow({ fqn, state }: StateRow) {
  if (!isStateRow(state)) {
    return null;
  }
  const { logicalId, resourceType, status, downstream } = state;
  const record = asRecord(state);
  const attr = asRecord(record["attr"]);
  const props = asRecord(record["props"]);
  const removalPolicy =
    REMOVAL_POLICIES.find((policy) => policy === record["removalPolicy"]) ?? null;
  const { facts, ...resource } = readResource(resourceType, { attr, props });
  const variables = rowVariables({ attr, props, bindings: record["bindings"] });
  return {
    fqn,
    logicalId,
    resourceType,
    status,
    downstream,
    namespace: namespaceOf(record["namespace"]),
    removalPolicy,
    ...resource,
    facts: [
      ...facts,
      ...(removalPolicy === null || removalPolicy === "destroy"
        ? []
        : [{ label: "Removal policy", value: removalPolicy }]),
    ],
    bindings: workerBindings(record["bindings"]),
    /** The `attr` values that a Worker binding names this row by, such as its bucket. */
    targets: targetFields(resourceType, attr),
    variables: variables.map(({ name, secret }) => ({ name, secret })),
    /** The variables that hold a URL and are no secret, each with the origin of its URL. */
    urlVariables: variables.flatMap(({ name, origin }) =>
      origin === null ? [] : [{ name, origin }],
    ),
    /** A Convex deployment's `siteUrl` and `url`, a Worker's `url` and `urls`, and each address. */
    urls: [
      ...new Set([
        ...[attr["siteUrl"], attr["url"], ...list(attr["urls"])]
          .filter((url) => typeof url === "string")
          .filter((url) => URL.canParse(url) && /^https?:\/\//.test(url)),
        ...resource.addresses.flatMap(({ href }) => (href === null ? [] : [href])),
      ]),
    ],
  };
}

export type DiagramRow = NonNullable<ReturnType<typeof readStateRow>>;

export interface DiagramBox {
  /** The fqn of the first row. */
  id: string;
  name: string;
  typeName: string;
  /** The resource type of the first row. */
  resourceType: string;
  category: ResourceCategory;
  icon: IconNode;
  /** The box's own rows: the row it stands for, and the rows with the same identity. */
  rows: [DiagramRow, ...DiagramRow[]];
  /** The rows without a box of their own that belong to this box. A row can belong to several. */
  folded: DiagramRow[];
  link: string | null;
  urls: string[];
  namespace: string[];
  /** The resource bindings of the box's Workers, by kind, then name. */
  bindings: BoxBinding[];
  /** What follows the type name, such as `production`. */
  qualifier: string | null;
  addresses: DiagramAddress[];
  providerNames: string[];
  schedules: string[];
  /** The removal policy that every own row has, when it keeps the resource. */
  removalPolicy: "retain" | "protect" | null;
  variables: { name: string; secret: boolean }[];
  urlVariables: { name: string; origin: string }[];
  /** What belongs to the box, as the lines it shows below its name, addresses and provider names. */
  parts: DiagramPart[];
}

/** A Worker binding of a box, with the other box that it names, if one does. */
export interface BoxBinding extends Omit<WorkerBinding, "match"> {
  box: DiagramBox | null;
}

/** `from` uses or depends on `to`. */
export interface DiagramLine {
  from: DiagramBox;
  to: DiagramBox;
  labels: string[];
}

type Group = [DiagramRow, ...DiagramRow[]];

const commonPrefix = ([first, ...rest]: [string[], ...string[][]]) =>
  rest.reduce((prefix, path) => {
    let index = 0;
    while (index < prefix.length && index < path.length && prefix[index] === path[index]) {
      index++;
    }
    return prefix.slice(0, index);
  }, first);

/**
 * The boxes and lines of a stage, from its state rows. Every row shows by name.
 *
 * A row is a box when its category is in `BOX_CATEGORIES`; rows of one type with the same identity
 * are one box. Every other row belongs to the boxes that use it (the boxes in its `downstream`),
 * else to the boxes it depends on, else to the boxes of the rows next to it. A row that then belongs
 * to no box is a box of its own.
 *
 * A line says that one box uses another: a binding that names it, a variable that holds its URL, or
 * a path of `downstream` between their rows through rows without a box. Two boxes that only share a
 * row get no line.
 *
 * `urls` are the URLs of every row of the stage.
 */
export const stageDiagram = (stateRows: readonly StateRow[]) =>
  stageDiagramFromRows(stateRows.flatMap((row) => readStateRow(row) ?? []));

/** `stageDiagram` of rows that `readStateRow` read, such as rows read in batches. */
export function stageDiagramFromRows(rows: readonly DiagramRow[]) {
  const upstream = new Map<string, string[]>(rows.map((row) => [row.fqn, []]));
  for (const row of rows) {
    for (const fqn of row.downstream) {
      upstream.get(fqn)?.push(row.fqn);
    }
  }
  const above = (fqn: string) => upstream.get(fqn) ?? [];

  const typed = boxIds(
    rows.filter((row) => BOX_CATEGORIES.has(resourceCategory(row.resourceType))),
  );
  const homes = homesOf(rows, typed, above);
  const boxes = boxGroups(rows.filter((row) => typed.has(row.fqn) || !homes.has(row.fqn))).map(
    boxOf,
  );
  const byId = new Map(boxes.map((box) => [box.id, box]));
  for (const row of rows) {
    for (const id of homes.get(row.fqn) ?? []) {
      byId.get(id)?.folded.push(row);
    }
  }
  for (const box of boxes) {
    box.bindings = boxBindings(box, boxes);
  }

  const owner = new Map(boxes.flatMap((box) => box.rows.map((row) => [row.fqn, box] as const)));
  const byOrigin = new Map<string, DiagramBox[]>();
  for (const box of boxes) {
    for (const origin of new Set(box.urls.map((url) => new URL(url).origin))) {
      byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), box]);
    }
  }
  for (const box of boxes) {
    box.parts = boxParts(box, byOrigin);
  }

  /** The boxes that a row of `box` depends on through rows without a box. */
  const dependencies = (box: DiagramBox) => {
    const found = new Set<DiagramBox>();
    const seen = new Set<string>();
    const queue = box.rows.flatMap((row) => above(row.fqn));
    for (let fqn = queue.pop(); fqn !== undefined; fqn = queue.pop()) {
      if (seen.has(fqn)) {
        continue;
      }
      seen.add(fqn);
      const other = owner.get(fqn);
      if (other === undefined) {
        queue.push(...above(fqn));
      } else {
        found.add(other);
      }
    }
    return found;
  };

  const uses = boxes.map((from) => {
    const used = new Map<DiagramBox, string[]>();
    const use = (to: DiagramBox, label: string) => {
      const labels = used.get(to) ?? [];
      used.set(to, label === "" || labels.includes(label) ? labels : [...labels, label]);
    };
    for (const binding of from.bindings) {
      if (binding.box !== null) {
        // The name of the box says the binding's name when the two are equal.
        const name = binding.name === binding.box.name ? null : binding.name;
        use(binding.box, [name, binding.detail].filter((part) => part !== null).join(" "));
      }
    }
    for (const { name, origin } of from.urlVariables) {
      for (const to of byOrigin.get(origin) ?? []) {
        use(to, name);
      }
    }
    for (const to of dependencies(from)) {
      use(to, "");
    }
    return { from, used };
  });
  const lines = boxes.flatMap((to) =>
    uses.flatMap(({ from, used }): DiagramLine[] => {
      const labels = used.get(to);
      return labels === undefined || to === from ? [] : [{ from, to, labels }];
    }),
  );

  return { boxes, lines, urls: new Set(rows.flatMap((row) => row.urls)) };
}

export type StageDiagram = ReturnType<typeof stageDiagramFromRows>;

/** What a box says under its name: its type name, its qualifier, then what starts it, in words. */
export const boxSubtitle = (box: DiagramBox) =>
  [box.typeName, box.qualifier, ...box.schedules].filter((part) => part !== null).join(", ");

export interface StageTreeNode {
  box: DiagramBox;
  /** The labels of the line from the box above, such as the binding name `PRICES`. */
  labels: string[];
  /** The boxes that this box uses. A repeated node has none. */
  children: StageTreeNode[];
  /** The box shows earlier in the tree, with its children there. */
  repeated: boolean;
}

/**
 * The boxes of a stage as a tree: each box under the box that uses it, from the boxes that no box
 * uses, in box order. A box that more than one box uses shows in full once, then by name. A box in
 * a loop of lines that no other box uses starts a tree of its own.
 */
export function stageTree({ boxes, lines }: StageDiagram) {
  const used = new Set(lines.map((line) => line.to));
  const shown = new Set<DiagramBox>();
  const node = (box: DiagramBox, labels: string[]): StageTreeNode => {
    if (shown.has(box)) {
      return { box, labels, children: [], repeated: true };
    }
    shown.add(box);
    return {
      box,
      labels,
      children: lines.filter((line) => line.from === box).map((line) => node(line.to, line.labels)),
      repeated: false,
    };
  };
  const roots = boxes.filter((box) => !used.has(box)).map((box) => node(box, []));
  for (const box of boxes) {
    if (!shown.has(box)) {
      roots.push(node(box, []));
    }
  }
  return roots;
}

/** A tree node's name with the labels of its line, such as `Prices (PRICES)`. */
export const nodeTitle = ({ box, labels }: StageTreeNode) =>
  labels.length === 0 ? box.name : `${box.name} (${labels.join(", ")})`;

/** The rows as groups that are one box each, in row order: rows of one type with the same identity. */
function boxGroups(rows: readonly DiagramRow[]) {
  const groups: Group[] = [];
  for (const row of rows) {
    const same =
      row.identity === null
        ? undefined
        : groups.find(
            ([first]) => first.resourceType === row.resourceType && first.identity === row.identity,
          );
    if (same) {
      same.push(row);
    } else {
      groups.push([row]);
    }
  }
  return groups;
}

/** The id of the box of each of `rows`, by fqn. */
const boxIds = (rows: readonly DiagramRow[]) =>
  new Map(boxGroups(rows).flatMap((group) => group.map((row) => [row.fqn, group[0].fqn] as const)));

/**
 * The ids of the boxes that each row without a box belongs to, by fqn. A row that belongs to no box
 * has no entry.
 */
function homesOf(
  rows: readonly DiagramRow[],
  boxIdOf: ReadonlyMap<string, string>,
  above: (fqn: string) => readonly string[],
) {
  const boxesAt = (fqns: readonly string[]) => [
    ...new Set(fqns.map((fqn) => boxIdOf.get(fqn)).filter((id) => id !== undefined)),
  ];
  const loose = rows.filter((row) => !boxIdOf.has(row.fqn));
  const homes = new Map<string, string[]>();
  for (const row of loose) {
    const users = boxesAt(row.downstream);
    const direct = users.length > 0 ? users : boxesAt(above(row.fqn));
    if (direct.length > 0) {
      homes.set(row.fqn, direct);
    }
  }
  for (let changed = true; changed;) {
    const next = loose.flatMap((row) => {
      const beside = [...row.downstream, ...above(row.fqn)].flatMap((fqn) => homes.get(fqn) ?? []);
      return homes.has(row.fqn) || beside.length === 0
        ? []
        : [{ fqn: row.fqn, ids: [...new Set(beside)] }];
    });
    for (const { fqn, ids } of next) {
      homes.set(fqn, ids);
    }
    changed = next.length > 0;
  }
  return homes;
}

/** The box of `members`, before the rows that belong to it, its bindings and its parts are set. */
function boxOf(members: Group): DiagramBox {
  const [first] = members;
  const ui = resourceTypeUI(first.resourceType);
  const secret = new Map<string, boolean>();
  const origins = new Map<string, string>();
  for (const row of members) {
    for (const variable of row.variables) {
      secret.set(variable.name, variable.secret || secret.get(variable.name) === true);
    }
    for (const { name, origin } of row.urlVariables) {
      origins.set(name, origins.get(name) ?? origin);
    }
  }
  const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
  return {
    id: first.fqn,
    name: members.map((row) => row.logicalId).join(", "),
    typeName: ui.name,
    resourceType: first.resourceType,
    category: resourceCategory(first.resourceType),
    icon: ui.icon,
    rows: members,
    folded: [],
    link: members.map((row) => row.link).find((link) => link !== null) ?? null,
    urls: [...new Set(members.flatMap((row) => row.urls))],
    namespace: commonPrefix([first.namespace, ...members.slice(1).map((row) => row.namespace)]),
    bindings: [],
    qualifier: members.map((row) => row.qualifier).find((qualifier) => qualifier !== null) ?? null,
    addresses: [
      ...new Map(
        members.flatMap((row) => row.addresses).map((address) => [address.text, address]),
      ).values(),
    ],
    providerNames: [...new Set(members.flatMap((row) => row.providerName ?? []))],
    schedules: members.flatMap((row) => row.schedules),
    removalPolicy:
      (["retain", "protect"] as const).find((policy) =>
        members.every((row) => row.removalPolicy === policy),
      ) ?? null,
    variables: [...secret].map(([name, isSecret]) => ({ name, secret: isSecret })).sort(byName),
    urlVariables: [...origins]
      .filter(([name]) => secret.get(name) !== true)
      .map(([name, origin]) => ({ name, origin }))
      .sort(byName),
    parts: [],
  };
}

/**
 * The bindings of the rows of `box`, each with the other box that holds a row it names: a row of the
 * binding's target type with each of its `attr` values. A binding to the box itself, such as the
 * Worker's own Durable Object class, names no other box.
 */
const boxBindings = (box: DiagramBox, boxes: readonly DiagramBox[]): BoxBinding[] =>
  box.rows
    .flatMap((row) => row.bindings)
    .map(({ match, ...binding }) => {
      const named = boxes.filter((other) =>
        other.rows.some(
          (row) =>
            match !== null &&
            match.types.includes(row.resourceType) &&
            match.values.every(([field, value]) => row.targets.get(field) === value),
        ),
      );
      return { ...binding, box: named.includes(box) ? null : (named[0] ?? null) };
    })
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));

/** More bindings of one kind than this show as their number. */
const LISTED_BINDINGS = 3;

/** The values of `items` by `key`, in key order. */
const groupedBy = <T>(items: readonly T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
};

/**
 * The lines of a box, in a fixed order: the short facts of its own rows, its bindings that name no
 * other box by kind, the rows that belong to it by type name, its variables, and its removal policy.
 * A fact shows once: a binding that names another box is the label of the line to that box, a
 * variable that holds the URL of a box is a line or nothing, and a name that the label already says
 * is left out.
 */
function boxParts(box: DiagramBox, byOrigin: ReadonlyMap<string, unknown>): DiagramPart[] {
  const secrets = box.variables.filter((variable) => variable.secret).length;
  const count = box.variables.length;
  const outside = box.urlVariables.filter(({ origin }) => !byOrigin.has(origin));
  return [
    ...box.rows.flatMap((row) => row.parts),
    ...groupedBy(
      box.bindings.filter((binding) => binding.box === null),
      (binding) => binding.kind,
    ).map(([label, bindings]) => ({
      label,
      items:
        bindings.length > LISTED_BINDINGS
          ? [diagramItem({ note: `${bindings.length} bindings` })]
          : bindings.map(({ name, target, detail }) =>
              diagramItem({ name: target ?? name, note: detail }),
            ),
    })),
    ...groupedBy(box.folded, (row) => resourceTypeUI(row.resourceType).name).map(
      ([label, rows]) => ({
        label,
        items: rows.map(({ logicalId, summary, fqn, status }) =>
          diagramItem({
            name:
              summary !== null && label.toLowerCase().split(/\W+/).includes(logicalId.toLowerCase())
                ? null
                : logicalId,
            note: summary,
            fqn,
            status: isSettled(status) ? null : status,
          }),
        ),
      }),
    ),
    ...(count === 0
      ? []
      : [
          {
            label: "Variables",
            items: [
              diagramItem({
                note:
                  secrets === 0
                    ? String(count)
                    : secrets === count
                      ? `${count} secret`
                      : `${count}, ${secrets} secret`,
              }),
            ],
          },
        ]),
    ...(outside.length === 0
      ? []
      : [
          {
            label: "URL variable",
            items: outside.map(({ name, origin }) =>
              diagramItem({ name, note: new URL(origin).host, href: origin }),
            ),
          },
        ]),
    ...(box.removalPolicy === null
      ? []
      : [{ label: box.removalPolicy === "retain" ? "Kept on destroy" : "Protected", items: [] }]),
  ];
}
