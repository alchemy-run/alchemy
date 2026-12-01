import * as Plugin from "@alchemy.run/formal-effect/Plugin";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";

// Classes and contexts the library does not know, as a library built on it
// declares its own: the tables construct them and read them, and the tests
// tell the prover what each is through a plugin.

/** A class of tagged, checked fields: `new Tick({ n })` fails as its schema does. */
export const Event = <const Tag extends string, const F extends Schema.Struct.Fields>(
  tag: Tag,
  fields: F,
) => {
  const Base: new (...args: Array<any>) => object = Schema.TaggedClass<any>(tag)(tag, fields);
  return class extends Base {
    static readonly kind = "Event";
    static readonly tag: Tag = tag;
  } as unknown as Schema.Class<any, Schema.TaggedStruct<Tag, F>, {}> & {
    readonly kind: "Event";
    readonly tag: Tag;
  };
};

/** An error of tagged, checked fields: `yield* new Refused({ n })` fails with it. */
export const Rejection = <const Tag extends string, const F extends Schema.Struct.Fields>(
  tag: Tag,
  fields: F,
) => {
  const Base: new (...args: Array<any>) => object = Schema.TaggedError<any>(tag)(tag, fields);
  return class extends Base {
    static readonly kind = "Rejection";
    static readonly tag: Tag = tag;
  } as unknown as Schema.Class<any, Schema.TaggedStruct<Tag, F>, {}> & {
    readonly kind: "Rejection";
    readonly tag: Tag;
  };
};

/** A context whose value is an input of the code, of a schema. */
export const RequestContext =
  <Self>() =>
  <const Key extends string, S extends Schema.Top>(
    key: Key,
    schema: S,
  ): Context.ServiceClass<Self, Key, S["Type"]> & { readonly schema: S } =>
    class extends Context.Service<Self, S["Type"]>()(key) {
      static readonly schema: S = schema;
    };

/** What these classes and contexts are, as a plugin of the prover. */
export const plugin: Plugin.Plugin = {
  classes: (cls) => {
    if (typeof cls !== "function") return undefined;
    const { kind, tag, fields } = cls as {
      readonly kind?: unknown;
      readonly tag?: unknown;
      readonly fields?: Readonly<Record<string, unknown>>;
    };
    return (kind === "Event" || kind === "Rejection") && typeof tag === "string"
      ? { kind, tag, fields: fields ?? {}, fails: kind === "Rejection" }
      : undefined;
  },
  inputs: (tag) => {
    if (typeof tag !== "function") return undefined;
    const { key, schema } = tag as { readonly key?: unknown; readonly schema?: unknown };
    return typeof key === "string" && schema !== undefined ? { key, schema } : undefined;
  },
  identify: (value) => {
    const tag = typeof value === "function" ? (value as { tag?: unknown }).tag : undefined;
    return typeof tag === "string" ? `tag ${tag}` : undefined;
  },
};

/** The prover's plugins, with these. */
export const layer = Plugin.layer(plugin);
