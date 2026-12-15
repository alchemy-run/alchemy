import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import * as Plugin from "@alchemy.run/formal-effect/Plugin";
import * as Source from "@alchemy.run/formal-effect/Source";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

// What the prover knows of Domain: the classes a handler constructs, the
// request contexts it reads, and the declarations a test runner may load twice.

const KINDS = ["Event", "Rejection", "Command"] as const;

/** Domain, as a plugin of the prover. */
export const plugin: Plugin.Plugin = {
  /** An event, a rejection or a command: what a handler may construct. */
  classes: (cls) => {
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
  },
  /** A request context: a tag with the schema of what it provides. */
  inputs: (tag) => {
    if (typeof tag !== "function") return undefined;
    const { key, schema } = tag as { readonly key?: unknown; readonly schema?: unknown };
    return typeof key === "string" && schema !== undefined ? { key, schema } : undefined;
  },
  /** What a Domain declaration is and its name: two loads of one file give classes that agree on it. */
  identify: (value) => {
    if (typeof value !== "function") return undefined;
    const cls = value as unknown as Readonly<Record<string, unknown>>;
    for (const key of [
      "modelName",
      "aggregateName",
      "decisionName",
      "policyName",
      "sagaName",
      "viewName",
      "projectionName",
      "rewriteName",
      "compactionName",
      "tag",
    ])
      if (typeof cls[key] === "string") return `${key} ${cls[key]}`;
    return undefined;
  },
  clockless: "outside decide",
};

/** The prover's plugins, with Domain's. */
export const layer: Layer.Layer<never> = Plugin.layer(plugin);

/** A loader that knows Domain's declarations. */
export const loader = (reading?: Source.Reading) =>
  Source.loader(reading).pipe(Effect.provide(layer));

/** An interpreter that knows Domain's classes and request contexts, and the plugins given with them. */
export const interpreter = (
  loader: Source.Loader,
  run: Value.Run = new Value.Run([]),
): Effect.Effect<Interpreter.Interpreter> =>
  Interpreter.make(loader, run).pipe(Effect.provide(layer));
