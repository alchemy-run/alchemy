import { icons, type IconName } from "../ResourceType/Icons.generated.ts";
import type { IconNode } from "../ResourceType/ResourceTypeUI.ts";
import {
  asRecord,
  isSecretValue,
  list,
  readString,
  safeUrl,
  strings,
  type JsonRecord,
} from "./Json.ts";

/**
 * How a binding names a row of the stage: the resource types of the row, and pairs of a field of
 * the binding and the field of the row's `attr` that holds the same value.
 */
interface TargetMatch {
  types: readonly string[];
  fields: readonly (readonly [binding: string, attr: string])[];
}

interface BindingKind {
  /** The name of the type in the bindings list of a Worker on the Cloudflare dashboard. */
  kind: string;
  icon: IconName;
  /** The field that names the target, such as the class of a Durable Object. */
  target?: string;
  match?: TargetMatch;
  /** A short note from the binding's own fields, such as the storage of a Durable Object. */
  detail?: (binding: JsonRecord) => string | undefined;
}

const rateLimit = (binding: JsonRecord) => {
  const { limit, period } = asRecord(binding["simple"]);
  return typeof limit === "number" && typeof period === "number"
    ? `${limit} per ${period} s`
    : undefined;
};

const WORKER = ["Cloudflare.Worker"];

/**
 * Each binding type that Alchemy writes for a Worker, by its Cloudflare `type`: those of
 * `Workers/WorkerAsyncBindings.ts` in `@alchemy.run/cloudflare`.
 */
const KINDS = new Map<string, BindingKind>([
  ["ai", { kind: "Workers AI", icon: "sparkles" }],
  ["ai_search", { kind: "AI Search", icon: "search", target: "instanceName" }],
  [
    "ai_search_namespace",
    {
      kind: "AI Search",
      icon: "search",
      target: "namespace",
      match: { types: ["Cloudflare.AI.SearchNamespace"], fields: [["namespace", "name"]] },
    },
  ],
  ["analytics_engine", { kind: "Analytics Engine", icon: "chart-line", target: "dataset" }],
  ["artifacts", { kind: "Artifacts", icon: "archive", target: "namespace" }],
  ["assets", { kind: "Assets", icon: "file" }],
  ["browser", { kind: "Browser Rendering", icon: "globe" }],
  [
    "d1",
    {
      kind: "D1 database",
      icon: "database",
      match: { types: ["Cloudflare.D1Database"], fields: [["databaseId", "databaseId"]] },
    },
  ],
  ["dispatch_namespace", { kind: "Dispatch namespace", icon: "layers", target: "namespace" }],
  [
    "durable_object_namespace",
    {
      kind: "Durable Object",
      icon: "boxes",
      target: "className",
      match: { types: WORKER, fields: [["scriptName", "workerName"]] },
      detail: (binding) => (binding["storage"] === "sqlite" ? "SQLite" : undefined),
    },
  ],
  ["flagship", { kind: "Flagship", icon: "flag", target: "appId" }],
  [
    "hyperdrive",
    {
      kind: "Hyperdrive",
      icon: "plug-zap",
      match: { types: ["Cloudflare.Hyperdrive"], fields: [["id", "hyperdriveId"]] },
    },
  ],
  ["images", { kind: "Images", icon: "image" }],
  ["k2", { kind: "K2", icon: "waves", target: "stream" }],
  [
    "kv_namespace",
    {
      kind: "KV namespace",
      icon: "key-round",
      match: {
        types: ["Cloudflare.KV.Namespace", "Cloudflare.KV.InstantNamespace"],
        fields: [["namespaceId", "namespaceId"]],
      },
    },
  ],
  ["mtls_certificate", { kind: "mTLS certificate", icon: "file-lock" }],
  ["pipelines", { kind: "Pipeline", icon: "waves", target: "pipeline" }],
  [
    "queue",
    {
      kind: "Queue",
      icon: "list-ordered",
      target: "queueName",
      match: { types: ["Cloudflare.Queues.Queue"], fields: [["queueName", "queueName"]] },
    },
  ],
  [
    "r2_bucket",
    {
      kind: "R2 bucket",
      icon: "hard-drive",
      target: "bucketName",
      match: {
        types: ["Cloudflare.R2.Bucket"],
        fields: [
          ["bucketName", "bucketName"],
          ["jurisdiction", "jurisdiction"],
        ],
      },
    },
  ],
  ["ratelimit", { kind: "Rate limiting", icon: "gauge", detail: rateLimit }],
  ["secrets_store_secret", { kind: "Secrets Store", icon: "key-round", target: "secretName" }],
  ["self_service", { kind: "Service binding", icon: "zap", target: "entrypoint" }],
  ["self_url", { kind: "Self URL", icon: "link" }],
  ["send_email", { kind: "Send Email", icon: "mail" }],
  [
    "service",
    {
      kind: "Service binding",
      icon: "zap",
      target: "service",
      match: { types: WORKER, fields: [["service", "workerName"]] },
      detail: (binding) => readString(binding, "entrypoint"),
    },
  ],
  ["stream", { kind: "Stream", icon: "video" }],
  [
    "vectorize",
    {
      kind: "Vectorize",
      icon: "layers",
      target: "indexName",
      match: { types: ["Cloudflare.VectorizeIndex"], fields: [["indexName", "indexName"]] },
    },
  ],
  ["version_metadata", { kind: "Version metadata", icon: "tag" }],
  ["vpc_service", { kind: "VPC service", icon: "network" }],
  ["worker_loader", { kind: "Worker Loader", icon: "zap" }],
  [
    "workflow",
    {
      kind: "Workflow",
      icon: "workflow",
      target: "workflowName",
      match: { types: ["Cloudflare.Workflow"], fields: [["workflowName", "workflowName"]] },
    },
  ],
]);

/**
 * Bindings that hold a value instead of naming a resource. Cloudflare lists them apart, as variables
 * and secrets, and their values are in clear text in the state.
 */
const SECRET_TYPES = new Set(["secret_text", "secret_key"]);
const VALUE_TYPES = new Set(["plain_text", "json", ...SECRET_TYPES]);

/**
 * A field that a binding or a row leaves out when it has its default value: an R2 binding in the
 * default jurisdiction has no `jurisdiction`.
 */
const DEFAULTS = new Map([["jurisdiction", "default"]]);

const readField = (record: JsonRecord, field: string) =>
  readString(record, field) ?? DEFAULTS.get(field);

/** The `attr` fields that a binding can name a row of each resource type by, such as `bucketName`. */
const TARGET_FIELDS = new Map<string, Set<string>>();
for (const { types, fields } of [...KINDS.values()].flatMap(({ match }) => match ?? [])) {
  for (const type of types) {
    TARGET_FIELDS.set(
      type,
      new Set([...(TARGET_FIELDS.get(type) ?? []), ...fields.map(([, attr]) => attr)]),
    );
  }
}

/** The values of the `TARGET_FIELDS` of a row of `resourceType`, from its `attr`. */
export const targetFields = (resourceType: string, attr: JsonRecord) =>
  new Map(
    [...(TARGET_FIELDS.get(resourceType) ?? [])].flatMap((field) => {
      const value = readField(attr, field);
      return value === undefined ? [] : [[field, value] as const];
    }),
  );

export interface WorkerBinding {
  /** The name in `env`, such as `PAGES`. */
  name: string;
  kind: string;
  icon: IconNode;
  /** What the binding names, when its own fields say it, such as the class `PageStore`. */
  target: string | null;
  /** `SQLite` of a Durable Object, the entrypoint of a service, the limit of a rate limit. */
  detail: string | null;
  /** The resource types of the target, and the `attr` values it holds, if the binding names one. */
  match: { types: readonly string[]; values: [attr: string, value: string][] } | null;
}

/** The `attr` values of the target that `binding` names, or null when a field is missing. */
function matchOf(binding: JsonRecord, match: TargetMatch | undefined): WorkerBinding["match"] {
  if (match === undefined) {
    return null;
  }
  const values = match.fields.flatMap(([field, attr]) => {
    const value = readField(binding, field);
    return value === undefined ? [] : [[attr, value] satisfies [string, string]];
  });
  return values.length === match.fields.length ? { types: match.types, values } : null;
}

/**
 * The resource bindings of a Worker row, from its `bindings`: Alchemy keeps each `env` entry as
 * `{ sid, data: { bindings: [{ type, name, ... }] } }`. A binding of a type that holds a value gives
 * nothing, and only the fields in `KINDS` are read.
 */
export function workerBindings(rowBindings: unknown): WorkerBinding[] {
  return list(rowBindings)
    .flatMap((group) => list(asRecord(asRecord(group)["data"])["bindings"]))
    .map(asRecord)
    .flatMap((binding) => {
      const type = readString(binding, "type");
      const name = readString(binding, "name");
      if (type === undefined || name === undefined || VALUE_TYPES.has(type)) {
        return [];
      }
      const spec = KINDS.get(type);
      return [
        {
          name,
          kind: spec?.kind ?? type,
          icon: icons[spec?.icon ?? "plug"],
          target: (spec?.target && readString(binding, spec.target)) ?? null,
          detail: spec?.detail?.(binding) ?? null,
          match: matchOf(binding, spec?.match),
        },
      ];
    });
}

/**
 * The variables of a row, in name order: the `env` values of its props that are no binding, its
 * bindings that hold a value, the `env` of each binding group, and the names in `attr.envNames` and
 * `attr.secretNames`. `origin` is the origin of a value that is a URL and no secret. No value leaves
 * this function.
 */
export function rowVariables(row: { attr: JsonRecord; props: JsonRecord; bindings: unknown }) {
  const found = new Map<string, { secret: boolean; origin: string | null }>();
  const add = (name: string, value: unknown, secret: boolean) => {
    const known = found.get(name);
    const url = safeUrl(value);
    found.set(name, {
      secret: secret || known?.secret === true,
      origin: known?.origin ?? (url === null ? null : new URL(url).origin),
    });
  };
  for (const [name, value] of Object.entries(asRecord(row.props["env"]))) {
    if (typeof value !== "object" || isSecretValue(value)) {
      add(name, value, isSecretValue(value));
    }
  }
  for (const group of list(row.bindings)) {
    const data = asRecord(asRecord(group)["data"]);
    for (const binding of list(data["bindings"]).map(asRecord)) {
      const type = readString(binding, "type");
      const name = readString(binding, "name");
      if (type !== undefined && name !== undefined && VALUE_TYPES.has(type)) {
        add(name, binding["text"], SECRET_TYPES.has(type) || isSecretValue(binding["text"]));
      }
    }
    for (const [name, value] of Object.entries(asRecord(data["env"]))) {
      add(name, value, isSecretValue(value));
    }
  }
  for (const name of strings(row.attr["envNames"])) {
    add(name, undefined, false);
  }
  for (const name of strings(row.attr["secretNames"])) {
    add(name, undefined, true);
  }
  return [...found]
    .map(([name, { secret, origin }]) => ({ name, secret, origin: secret ? null : origin }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
