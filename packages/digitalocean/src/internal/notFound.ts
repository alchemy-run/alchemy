import type { NotFound } from "@distilled.cloud/digitalocean";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export const noneIfNotFound = <A, E, R>(read: Effect.Effect<A, E | NotFound, R>) =>
  read.pipe(
    Effect.asSome,
    // A typed none keeps the result `Option<A>`, not `Option<never> | Option<A>`.
    Effect.catchTag("NotFound", () => Effect.succeed(Option.none<A>())),
  );

export const ignoreNotFound = <A, E, R>(effect: Effect.Effect<A, E | NotFound, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchTag("NotFound", () => Effect.void),
  );
