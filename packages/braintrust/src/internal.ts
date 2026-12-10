import type { NotFound, ResourceNotFound } from "@distilled.cloud/braintrust/Errors";
import * as Effect from "effect/Effect";

/**
 * Treat Braintrust's `NotFound` (404) and `ResourceNotFound` (403 with
 * `"does not exist"`) as absent, while letting genuine `Forbidden` errors
 * propagate.
 */
export const catchNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A | undefined, Exclude<E, NotFound | ResourceNotFound>, R> =>
  Effect.catch(effect, (e) =>
    e._tag === "NotFound" || e._tag === "ResourceNotFound"
      ? Effect.undefined
      : Effect.fail(e as Exclude<E, NotFound | ResourceNotFound>),
  );

export const ignoreNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A | void, Exclude<E, NotFound | ResourceNotFound>, R> =>
  Effect.catch(effect, (e) =>
    e._tag === "NotFound" || e._tag === "ResourceNotFound"
      ? Effect.void
      : Effect.fail(e as Exclude<E, NotFound | ResourceNotFound>),
  );
