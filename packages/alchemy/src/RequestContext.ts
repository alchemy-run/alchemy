/**
 * Services a middleware provides to a request, such as the current actor,
 * with a schema so they can leave the fiber that provided them: carried
 * with a command to where it is decided, or stored with an agent's session
 * and given back on every later call.
 *
 * @module
 */
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The JSON form of a request's context, by service key. */
export type Json = Readonly<Record<string, unknown>>;

interface Registered {
  readonly tag: Context.Key<unknown, unknown>;
  readonly encode: (value: unknown) => unknown;
  readonly decode: (json: unknown) => unknown;
}

const registry = new Map<string, Registered>();

/** Each request context's `context` function: building a context from a value, and nothing else. */
const contexts = new WeakSet<object>();

/**
 * Whether `fn` is a request context's `context` function, which only builds
 * a `Context` from a value. A tool that reads code without running it (a
 * prover) may take it to be pure.
 *
 * @internal
 */
export const isContextOf = (fn: unknown): boolean => typeof fn === "function" && contexts.has(fn);

/**
 * The class type returned by {@link make}.
 */
export interface RequestContextClass<
  Self,
  Key extends string,
  S extends Schema.Top,
> extends Context.ServiceClass<Self, Key, S["Type"]> {
  /** Encodes the value so it can travel with a request, or be stored. */
  readonly schema: S;
}

/**
 * Stored request context that can no longer be read: its key was renamed,
 * or its schema changed so the stored value no longer decodes.
 */
export class RequestContextError extends Data.TaggedError("RequestContextError")<{
  /** The service key of the value that could not be read. */
  readonly key: string;
  readonly reason: "unknown" | "invalid";
  readonly cause?: unknown;
}> {
  override get message() {
    return this.reason === "unknown"
      ? `Unknown request context '${this.key}'`
      : `Request context '${this.key}' does not decode with its schema`;
  }
}

/**
 * Declare a service a middleware provides to a request, such as the
 * current actor. It is a Context service with a schema: whatever it
 * guards reads it with `yield*`, and the schema lets it be carried
 * elsewhere (a command's `decide` in a Durable Object) or stored (an
 * agent's session, which acts as the same person on every call).
 *
 * **Example:** The current actor, and the middleware that provides it
 * ```typescript
 * import * as Alchemy from "alchemy";
 * import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
 * import * as Schema from "effect/Schema";
 *
 * export class Customer extends Alchemy.RequestContext<Customer>()("Shop/Customer", Schema.String) {}
 *
 * export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()(
 *   "Unauthenticated",
 *   {},
 * ) {}
 *
 * export class Session extends RpcMiddleware.Service<Session, { provides: Customer }>()(
 *   "Shop/Session",
 *   { error: Unauthenticated },
 * ) {}
 * ```
 */
export const make =
  <Self>() =>
  <const Key extends string, S extends Schema.Top>(
    key: Key,
    schema: S,
  ): RequestContextClass<Self, Key, S> => {
    const Tag = Context.Service<Self, S["Type"]>()(key);
    const codec = Schema.toCodecJson(
      schema as unknown as Schema.Codec<unknown, unknown>,
    ) as Schema.Codec<unknown, unknown>;
    registry.set(key, {
      tag: Tag as unknown as Context.Key<unknown, unknown>,
      // oxlint-disable-next-line effecttsgo/schema-sync -- context codecs are sync by contract
      encode: Schema.encodeUnknownSync(codec),
      // oxlint-disable-next-line effecttsgo/schema-sync -- context codecs are sync by contract
      decode: Schema.decodeUnknownSync(codec),
    });
    const cls = class extends Tag {
      static readonly schema: S = schema;
      // Its own function, so a prover can tell it from any other.
      static override readonly context = (value: S["Type"]) => Context.make(Tag, value);
    };
    contexts.add(cls.context);
    return cls as unknown as RequestContextClass<Self, Key, S>;
  };

const EMPTY_JSON: Json = Object.freeze({});

/**
 * Encode every request context service present in the current fiber.
 *
 * @internal
 */
export const capture: Effect.Effect<Json> = Effect.map(Effect.context<never>(), (context) => {
  if (registry.size === 0 || context.mapUnsafe.size === 0) return EMPTY_JSON;
  let captured: Record<string, unknown> | undefined;
  for (const [key, entry] of registry) {
    if (context.mapUnsafe.has(key)) {
      if (captured === undefined) captured = {};
      captured[key] = entry.encode(context.mapUnsafe.get(key));
    }
  }
  return captured ?? EMPTY_JSON;
});

/**
 * Decode captured request context back into the services it was.
 *
 * @internal
 */
export const restore = (json: Json): Effect.Effect<Context.Context<never>, RequestContextError> => {
  if (json === EMPTY_JSON) return Effect.succeed(Context.empty());
  return Effect.suspend(() => {
    let context = Context.empty() as Context.Context<unknown>;
    for (const key in json) {
      if (!Object.prototype.hasOwnProperty.call(json, key)) continue;
      const entry = registry.get(key);
      if (!entry) return Effect.fail(new RequestContextError({ key, reason: "unknown" }));
      let decoded: unknown;
      try {
        decoded = entry.decode(json[key]);
      } catch (cause) {
        return Effect.fail(new RequestContextError({ key, reason: "invalid", cause }));
      }
      context = Context.add(context, entry.tag, decoded);
    }
    return Effect.succeed(context as Context.Context<never>);
  });
};
