import { effectClass } from "alchemy/Util/effect";
import { type InstanceServices, ObjectHost } from "alchemy/Workers/ObjectHost";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

export { ObjectState as DurableObjectState } from "alchemy/Workers/ObjectHost";

type Method<Args extends unknown[] = never[], A = unknown> = (
  ...args: Args
) => Effect.Effect<A, unknown, InstanceServices>;

/** Methods run with the object's services. The caller only sees the workflow result. */
export type DurableObjectStub<Shape> = {
  readonly [K in keyof Shape]: Shape[K] extends Method<infer Args, infer A>
    ? (...args: Args) => Effect.Effect<A, Cause.UnknownError>
    : never;
};

/** All objects of one class on this host. */
export interface DurableObjectNamespace<Shape> {
  /** Calls to the same name share storage and run one at a time. */
  getByName(name: string): DurableObjectStub<Shape>;
}

/**
 * Declare a Durable Object on the current DBOS host. Yield the class before
 * `DBOS.launch()` on every worker to register it and get its namespace.
 * The implementation runs once per workflow. Keep durable state in
 * `DurableObjectState.storage`. Failed workflows surface as `Cause.UnknownError`.
 *
 * **Example:** A counter that survives restarts
 * ```typescript
 * import * as Dbos from "@alchemy.run/dbos";
 * import { DBOS } from "@dbos-inc/dbos-sdk";
 * import * as Effect from "effect/Effect";
 *
 * class Counter extends Dbos.DurableObject<Counter>()(
 *   "Counter",
 *   Effect.gen(function* () {
 *     const { storage } = yield* Dbos.DurableObjectState;
 *     return {
 *       add: Effect.fn(function* (by: number) {
 *         const count = ((yield* storage.get<number>("count")) ?? 0) + by;
 *         yield* storage.put("count", count);
 *         return count;
 *       }),
 *     };
 *   }),
 * ) {}
 *
 * // Configure DBOS with a Postgres URL before running the program.
 * const program = Effect.gen(function* () {
 *   const counters = yield* Counter;
 *   yield* Effect.acquireRelease(
 *     Effect.promise(() => DBOS.launch()),
 *     () => Effect.promise(() => DBOS.shutdown({ workflowCompletionTimeoutMS: 5_000 })),
 *   );
 *   return yield* counters.getByName("visits").add(1);
 * });
 *
 * await program.pipe(Effect.provide(Dbos.layerObjectHost("App")), Effect.scoped, Effect.runPromise);
 * ```
 *
 * @primitive
 * @peer @dbos-inc/dbos-sdk
 */
export const DurableObject =
  <Self>() =>
  <Shape extends Record<string, Method> & { readonly then?: never }>(
    name: string,
    impl: Effect.Effect<Shape, never, InstanceServices>,
  ) =>
    effectClass<Shape>()(
      Effect.gen(function* () {
        const host = yield* ObjectHost;
        const namespace = yield* host.declare(name, impl);
        return namespace as DurableObjectNamespace<Self>;
      }),
    );
