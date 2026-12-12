import type { NotFound } from "@distilled.cloud/braintrust/Errors";
import * as Effect from "effect/Effect";

// A 403 can mean revoked access. Only a 404 establishes absence.
export const catchNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A | undefined, Exclude<E, NotFound>, R> =>
  Effect.catch(effect, (e) =>
    e._tag === "NotFound" ? Effect.undefined : Effect.fail(e as Exclude<E, NotFound>),
  );

export const ignoreNotFound = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A | void, Exclude<E, NotFound>, R> =>
  Effect.catch(effect, (e) =>
    e._tag === "NotFound" ? Effect.void : Effect.fail(e as Exclude<E, NotFound>),
  );
