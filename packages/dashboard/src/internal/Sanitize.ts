// What the dashboard API gives of a stage. Alchemy state holds secrets in clear text, such as the
// value of an `Alchemy.Random` or a plain text binding, so the API never gives a whole `attr`,
// `props` or output: each field of a row is read on its own, from an allowlist, into a `RowRecord`.
// The Worker and the browser both build the stage payload from these records.
import * as Schema from "effect/Schema";
import { resourceTypeUI } from "./ResourceType/ResourceTypeUI.ts";
import type { RowRecord, StagePayload } from "./Schema.ts";
import { isSecretValue, REDACTED, safeUrl, strings } from "./Stack/Json.ts";
import {
  namespaceOf,
  readStateRow,
  stageDiagramFromRows,
  type DiagramBox,
  type DiagramPart,
  type DiagramRow,
  type StateRow,
} from "./Stack/StackDiagram.ts";

/** A JSON text of the state, with each secret value replaced by `REDACTED` while it parses. */
export function parseWithoutSecretValues(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => (isSecretValue(value) ? REDACTED : value));
}

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const readString = (record: Readonly<Record<string, unknown>>, key: string) => {
  const value = record[key];
  return typeof value === "string" ? value : null;
};

const safeUrls = (values: readonly unknown[]) => [
  ...new Set(values.map(safeUrl).filter((url) => url !== null)),
];

/** Bounds of the walk through a stage output, which a stack writes freely. */
const OUTPUT_DEPTH = 6;
const OUTPUT_URLS = 50;

/**
 * What the dashboard shows of a stage output. `outputUrls` are the origins of its URLs, in order: a
 * key or a path of the output can name a secret, such as the path of a webhook URL.
 */
export function stageOutput(output: unknown) {
  const origins = new Set<string>();
  const walk = (value: unknown, depth: number) => {
    if (origins.size >= OUTPUT_URLS || depth > OUTPUT_DEPTH) {
      return;
    }
    const url = safeUrl(value);
    if (url !== null) {
      origins.add(new URL(url).origin);
    } else if (Array.isArray(value)) {
      value.forEach((item) => walk(item, depth + 1));
    } else if (isRecord(value)) {
      Object.values(value).forEach((item) => walk(item, depth + 1));
    }
  };
  walk(output, 0);
  return { outputUrls: [...origins].sort((a, b) => a.localeCompare(b)) };
}

/** The fields that every summary reads from a state row itself. */
const isRowHead = Schema.is(
  Schema.Struct({
    logicalId: Schema.String,
    resourceType: Schema.String,
    status: Schema.String,
  }),
);

/** `parts` with each link that `safeUrl` keeps. */
const safeParts = (parts: readonly DiagramPart[]) =>
  parts.map(({ label, items }) => ({
    label,
    items: items.map((item) => ({ ...item, href: safeUrl(item.href) })),
  }));

/** The allowlisted fields of a state row, as parsed by `parseWithoutSecretValues`. */
export function rowRecord(row: StateRow): RowRecord {
  const { fqn, state } = row;
  const record = isRecord(state) ? state : {};
  const head = isRowHead(state) ? state : null;
  const read = readStateRow(row);
  const dashboardHref = safeUrl(read?.dashboard?.href);
  return {
    fqn,
    id: readString(record, "instanceId"),
    logicalId: head?.logicalId ?? fqn,
    resourceType: head?.resourceType ?? "unknown",
    status: head?.status ?? "unknown",
    namespace: namespaceOf(record["namespace"]),
    downstream: strings(record["downstream"]),
    diagram: read && {
      removalPolicy: read.removalPolicy,
      identity: safeUrl(read.identity),
      // A route pattern has no link; an address whose link is not safe is left out.
      addresses: read.addresses.flatMap(({ text, href }) => {
        const safe = safeUrl(href);
        return href !== null && safe === null ? [] : [{ text, href: safe }];
      }),
      providerName: read.providerName,
      qualifier: read.qualifier,
      schedules: read.schedules,
      summary: read.summary,
      parts: safeParts(read.parts),
      variables: read.variables,
      urlVariables: read.urlVariables.flatMap(({ name, origin }) => {
        const safe = safeUrl(origin);
        return safe === null ? [] : [{ name, origin: new URL(safe).origin }];
      }),
      facts: read.facts,
      dashboard:
        read.dashboard && dashboardHref
          ? { href: dashboardHref, label: read.dashboard.label }
          : null,
      bindings: read.bindings.map(({ name, kind, icon, target, detail, match }) => ({
        name,
        kind,
        icon,
        target,
        detail,
        match: match && { types: match.types, values: match.values },
      })),
      targets: [...read.targets].sort(([a], [b]) => a.localeCompare(b)),
      urls: safeUrls(read.urls),
      link: safeUrl(read.link),
    },
  };
}

/** The row of the diagram that a record gives, or null for a row that the diagram does not read. */
function diagramRow({ diagram, ...record }: RowRecord): DiagramRow | null {
  return (
    diagram && {
      fqn: record.fqn,
      logicalId: record.logicalId,
      resourceType: record.resourceType,
      status: record.status,
      downstream: [...record.downstream],
      namespace: [...record.namespace],
      removalPolicy: diagram.removalPolicy,
      identity: diagram.identity,
      addresses: [...diagram.addresses],
      link: diagram.link,
      providerName: diagram.providerName,
      qualifier: diagram.qualifier,
      schedules: [...diagram.schedules],
      summary: diagram.summary,
      parts: diagram.parts.map(({ label, items }) => ({ label, items: [...items] })),
      facts: [...diagram.facts],
      dashboard: diagram.dashboard,
      bindings: diagram.bindings.map((binding) => ({
        ...binding,
        match: binding.match && {
          types: binding.match.types,
          values: binding.match.values.map((pair) => [...pair]),
        },
      })),
      targets: new Map(diagram.targets),
      variables: [...diagram.variables],
      urlVariables: [...diagram.urlVariables],
      urls: [...diagram.urls],
    }
  );
}

const boxBinding = ({ name, kind, icon, target, detail, box }: DiagramBox["bindings"][number]) => ({
  name,
  kind,
  icon,
  target,
  detail,
  box: box?.id ?? null,
});

/**
 * What the diagram reads of a row: the boxes that hold it, its facts, URLs, dashboard page,
 * the names that bindings match it by, and its bindings with the box that each names.
 */
function diagramFields(row: DiagramRow | undefined, boxes: readonly DiagramBox[]) {
  const own = boxes.find((box) => box.rows.some((other) => other.fqn === row?.fqn));
  return {
    boxes: boxes.map((box) => box.id),
    facts: row?.facts ?? [],
    urls: row?.urls ?? [],
    link: row?.link ?? null,
    dashboard: row?.dashboard ?? null,
    // An R2 bucket reads as in the jurisdiction `default` unless it names another one.
    names: Object.fromEntries(
      [...(row?.targets ?? new Map<string, string>())]
        .filter(([field, value]) => !(field === "jurisdiction" && value === "default"))
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    bindings: (row?.bindings ?? []).map((binding) =>
      boxBinding(
        own?.bindings.find((other) => other.name === binding.name) ?? { ...binding, box: null },
      ),
    ),
  };
}

/**
 * The payload of a whole stage, from the records of its rows, read at once or in batches, and the
 * `stageOutput` of its output. A record that repeats an fqn counts once.
 */
export function assembleStagePayload({
  stack,
  stage,
  rows,
  outputUrls,
}: {
  stack: string;
  stage: string;
  rows: readonly RowRecord[];
  outputUrls: readonly string[];
}): StagePayload {
  const sorted = [...new Map(rows.map((row) => [row.fqn, row])).values()].sort((a, b) =>
    a.fqn.localeCompare(b.fqn),
  );
  const diagramRows = new Map(
    sorted.flatMap((record) => {
      const row = diagramRow(record);
      return row === null ? [] : [[row.fqn, row] as const];
    }),
  );
  const diagram = stageDiagramFromRows([...diagramRows.values()]);
  const boxesOf = new Map<string, DiagramBox[]>();
  for (const box of diagram.boxes) {
    for (const { fqn } of [...box.rows, ...box.folded]) {
      boxesOf.set(fqn, [...(boxesOf.get(fqn) ?? []), box]);
    }
  }

  const upstream = new Map<string, string[]>();
  for (const { fqn, downstream } of sorted) {
    for (const target of downstream) {
      upstream.set(target, [...(upstream.get(target) ?? []), fqn]);
    }
  }

  const resources = sorted.map((row) => {
    const ui = resourceTypeUI(row.resourceType);
    return {
      fqn: row.fqn,
      id: row.id,
      logicalId: row.logicalId,
      type: row.resourceType,
      typeName: ui.name,
      category: ui.category,
      status: row.status,
      namespace: row.namespace,
      downstream: [...row.downstream].sort(),
      upstream: (upstream.get(row.fqn) ?? []).sort(),
      ...diagramFields(diagramRows.get(row.fqn), boxesOf.get(row.fqn) ?? []),
    };
  });

  return {
    stack,
    stage,
    diagram: {
      boxes: diagram.boxes.map((box) => ({
        id: box.id,
        name: box.name,
        typeName: box.typeName,
        qualifier: box.qualifier,
        resourceType: box.resourceType,
        category: box.category,
        icon: box.icon,
        statuses: [...new Set(box.rows.map((row) => row.status))].sort(),
        addresses: box.addresses,
        schedules: box.schedules,
        providerNames: box.providerNames,
        parts: safeParts(box.parts),
        link: box.link,
        urls: box.urls,
        namespace: box.namespace,
        rows: box.rows.map((row) => row.fqn),
        folded: box.folded.map((row) => row.fqn),
        bindings: box.bindings.map(boxBinding),
        variables: box.variables,
        urlVariables: box.urlVariables,
      })),
      lines: diagram.lines.map(({ from, to, labels }) => ({ from: from.id, to: to.id, labels })),
    },
    resources,
    outputUrls,
  };
}
