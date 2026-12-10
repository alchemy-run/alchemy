import * as Effect from "effect/Effect";

/**
 * Treat Braintrust's `NotFound` (404) and `ResourceNotFound` (403 with
 * `"does not exist"`) as absent, while letting genuine `Forbidden` errors
 * propagate.
 */
export const catchNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.catchTag("NotFound" as never, () => Effect.undefined),
    Effect.catchTag("ResourceNotFound" as never, () => Effect.undefined),
  ) as Effect.Effect<
    A | undefined,
    Exclude<E, { readonly _tag: "NotFound" | "ResourceNotFound" }>,
    R
  >;

export const ignoreNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.catchTag("NotFound" as never, () => Effect.void),
    Effect.catchTag("ResourceNotFound" as never, () => Effect.void),
  ) as Effect.Effect<A | void, Exclude<E, { readonly _tag: "NotFound" | "ResourceNotFound" }>, R>;
