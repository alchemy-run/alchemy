import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import * as Source from "@alchemy.run/formal-effect/Source";
import * as Value from "@alchemy.run/formal-effect/Value";

// What the prover knows of Domain: the classes a handler constructs, the
// request contexts it reads, and the declarations a test runner may load twice.

const KINDS = ["Event", "Rejection", "Command"] as const;

/** An event, a rejection or a command: what a handler may construct. */
const declared = (cls: unknown): Interpreter.Declared | undefined => {
  if (typeof cls !== "function") return undefined;
  const { kind, tag, fields } = cls as {
    readonly kind?: unknown;
    readonly tag?: unknown;
    readonly fields?: unknown;
  };
  if (!(KINDS as ReadonlyArray<unknown>).includes(kind) || typeof tag !== "string")
    return undefined;
  return {
    kind: kind as (typeof KINDS)[number],
    tag,
    fields: (fields ?? {}) as Readonly<Record<string, unknown>>,
    // `yield* new Rejected()` fails the handler with it.
    fails: kind === "Rejection",
  };
};

/** A request context: a tag with the schema of what it provides. */
const context = (tag: unknown): Interpreter.DeclaredContext | undefined => {
  if (typeof tag !== "function") return undefined;
  const { key, schema } = tag as { readonly key?: unknown; readonly schema?: unknown };
  return typeof key === "string" && schema !== undefined ? { key, schema } : undefined;
};

/** What a Domain declaration is and its name: two loads of one file give classes that agree on it. */
export const identityOf: Source.Identify = (value) => {
  if (typeof value !== "function") return undefined;
  const cls = value as unknown as Readonly<Record<string, unknown>>;
  for (const key of [
    "modelName",
    "aggregateName",
    "decisionName",
    "policyName",
    "sagaName",
    "viewName",
    "tag",
  ])
    if (typeof cls[key] === "string") return `${key} ${cls[key]}`;
  return undefined;
};

/** A loader that knows Domain's declarations. */
export const loader = (reading?: Source.Reading) => Source.loader(reading, identityOf);

/** An interpreter that knows Domain's classes and request contexts. */
export const interpreter = (
  loader: Source.Loader,
  run: Value.Run = new Value.Run([]),
): Interpreter.Interpreter => {
  const made = Interpreter.make(loader, run);
  made.hooks.classes = declared;
  made.hooks.contexts = context;
  made.hooks.clockless = "outside decide";
  return made;
};
