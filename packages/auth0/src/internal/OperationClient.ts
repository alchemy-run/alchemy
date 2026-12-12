import type { PaginatedCall } from "@distilled.cloud/core/api";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A request without the members the binding fills, optional when nothing is left to pass. */
type Args<I> = {} extends I ? [request?: I] : [request: I];

type Without<I, K extends PropertyKey> = [K] extends [never] ? I : Omit<I, K>;

/**
 * The runtime client of a binding that exposes one distilled operation
 * (see `makeOperationHttpBinding`): the operation's call, without the
 * request members `K` the binding fills from its resource, with `.pages`
 * and `.items` when the operation is paginated. Calls run only inside a
 * deployed host.
 */
export type OperationClient<Op, K extends PropertyKey = never> =
  Op extends Effect.Effect<infer F, never, unknown>
    ? F extends PaginatedCall<infer I, infer O, infer E, never, infer Item>
      ? {
          (...request: Args<Without<I, K>>): Effect.Effect<O, E, RuntimeContext>;
          /** Every page, requested as the stream is read. */
          readonly pages: (...request: Args<Without<I, K>>) => Stream.Stream<O, E, RuntimeContext>;
          /** Every item of every page, requested as the stream is read. */
          readonly items: (
            ...request: Args<Without<I, K>>
          ) => Stream.Stream<Item, E, RuntimeContext>;
        }
      : F extends (input: infer I) => Effect.Effect<infer O, infer E, never>
        ? (...request: Args<Without<I, K>>) => Effect.Effect<O, E, RuntimeContext>
        : never
    : never;
