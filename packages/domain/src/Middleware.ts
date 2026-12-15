import * as Effect from "effect/Effect";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { DefinitionError, InvalidSuppliedField } from "./DefinitionError.ts";
import { inputSchema } from "./internal.ts";

/**
 * The middleware a Command or View declares, run in list order: the first
 * entry is the outermost and runs first, and what it provides reaches every
 * later entry and the handler (e.g. `[Session, MfaChallenge]` authenticates,
 * then challenges).
 */
export type List = ReadonlyArray<RpcMiddleware.AnyService>;

const Supply = Symbol.for("alchemy/Domain/Middleware/Supply");

/** Fields a middleware supplies to the next middleware and the handler. */
export interface Supply<F extends Schema.Struct.Fields, R> {
  readonly [Supply]: true;
  readonly fields: F;
  readonly resolve: Effect.Effect<Schema.Struct<F>["Type"], never, R>;
}

/**
 * Declare `static readonly supplies` on an RPC middleware service. The effect
 * runs inside that middleware, after it provides its services. Commands and
 * queries declare the same fields in their input. Only the Api omits them
 * from its client and wire schema; direct sends still take the complete input.
 *
 * ```ts
 * static readonly supplies = Domain.Middleware.supply(
 *   { tenant: TenantId },
 *   Effect.map(Session, ({ tenant }) => ({ tenant })),
 * )
 * ```
 */
export const supply = <const F extends Schema.Struct.Fields, R>(
  fields: F,
  values: Effect.Effect<Schema.Struct<NoInfer<F>>["Type"], never, R>,
): Supply<F, R> => {
  const decode = Schema.decodeUnknownEffect(Schema.toType(Schema.Struct(fields)), {
    onExcessProperty: "error",
  });
  return { [Supply]: true, fields, resolve: Effect.flatMap(values, decode).pipe(Effect.orDie) };
};

type Supplied<M> = M extends { readonly supplies: Supply<infer F, infer _R> } ? keyof F : never;

/** The fields a caller supplies, before middleware runs. */
export type ClientInput<I, Ms extends List> = [Supplied<Ms[number]>] extends [never]
  ? I
  : Omit<I, Supplied<Ms[number]>>;

/** @internal */
export const suppliedBy = (
  service: RpcMiddleware.AnyService & {
    readonly supplies?: Supply<Schema.Struct.Fields, unknown>;
  },
) => (service.supplies?.[Supply] ? service.supplies : undefined);

const strict = <F extends Schema.Struct.Fields>(schema: Schema.Struct<F>) =>
  schema.rebuild(
    Schema.StructWithRest(schema, [
      Schema.Record(
        Schema.String.check(Schema.makeFilter((key) => !Object.hasOwn(schema.fields, key))),
        Schema.Never,
      ),
    ]).ast,
  );

/** @internal */
export const payload = <
  F extends Schema.Struct.Fields,
  const Ms extends List,
  const O extends Schema.Struct.Fields,
>(
  name: string,
  fields: F | undefined,
  middleware: Ms,
  options: O,
) => {
  let visible: Record<string, Schema.Constraint> | undefined;
  for (const service of middleware) {
    const source = suppliedBy(service);
    if (!source) continue;
    visible ??= { ...fields };
    for (const [key, schema] of Object.entries(source.fields)) {
      if (!Object.hasOwn(visible, key) || visible[key] !== schema) {
        throw new DefinitionError({
          reason: new InvalidSuppliedField({ entity: name, field: key }),
        });
      }
      delete visible[key];
    }
  }
  const input = inputSchema((visible ?? fields) as ClientInput<F, Ms>);
  const envelope = Schema.Struct({
    ...options,
    input: visible && Object.keys(visible).length ? strict(input) : input,
  });
  return visible ? strict(envelope) : envelope;
};

/** The services a list of middleware provides to what it guards. */
export type Provides<Ms extends List> = Ms[number] extends infer M
  ? M extends RpcMiddleware.AnyService
    ? RpcMiddleware.Provides<M["Identifier"]>
    : never
  : never;

/** The errors a list of middleware can fail a request with. */
export type Errors<Ms extends List> = Ms[number] extends infer M
  ? M extends RpcMiddleware.AnyService
    ? RpcMiddleware.Error<M["Identifier"]>
    : never
  : never;

/**
 * An RPC with a list of middleware applied, added last entry first like
 * {@link apply}: what an entry provides satisfies what a later entry requires.
 */
export type Apply<R extends Rpc.Any, Ms extends List> = Ms extends readonly [
  ...infer Init extends List,
  infer Last extends RpcMiddleware.AnyService,
]
  ? Apply<Rpc.AddMiddleware<R, Last>, Init>
  : R;

/**
 * Apply a list of middleware to an RPC so it runs in list order. The RPC
 * server wraps the handler once per middleware in the order they were added,
 * so the last one added is the outermost: add the list in reverse. @internal
 */
export const apply = <R extends Rpc.Any, const Ms extends List>(
  rpc: R,
  middleware: Ms,
): Apply<R, Ms> =>
  middleware.reduceRight<Rpc.Any>(
    (current, service) => (current as Rpc.Rpc<string>).middleware(service),
    rpc,
  ) as Apply<R, Ms>;
