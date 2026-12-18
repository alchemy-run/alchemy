import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { currentCredentialsDigest, withCreateGate } from "./internal/clientState.ts";

/** Railway's 30-second create window plus one second of headroom. */
const CREATE_WINDOW_MS = 31_000;

const isCreateRefusal = (error: { readonly _tag: string; readonly retryAfter?: number }) =>
  error._tag === "RailwayRateLimited" && error.retryAfter === undefined;

/** Maximum delay between resends of a refused create. */
const CREATE_REFUSAL_MAX_DELAY_MS = 30_000;

/** At most 8 sends of one create (2 + 4 + 8 + 16 + 30 + 30 + 30 = 120s total wait). */
const CREATE_REFUSAL_RESENDS = 7;

/**
 * Serializes project/environment create calls under the same Railway
 * credentials 31 seconds apart across Railway's 30-second creation window,
 * resending only unambiguous rate-limit refusals (`RailwayRateLimited` with no
 * `retryAfter`). Other mutation failures propagate so an ambiguous create is
 * never replayed.
 */
export const waitOutCreateRateLimit = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const digest = yield* currentCredentialsDigest;
    return yield* withCreateGate(digest, (readLastAcceptedAt, recordAcceptedAt) => {
      const send = Effect.gen(function* () {
        const previous = yield* readLastAcceptedAt;
        if (previous !== undefined) {
          const now = yield* Clock.currentTimeMillis;
          if (now >= previous) {
            const wait = previous + CREATE_WINDOW_MS - now;
            if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
          }
        }
        const result = yield* effect;
        const acceptedAt = yield* Clock.currentTimeMillis;
        yield* recordAcceptedAt(acceptedAt);
        return result;
      });
      const attempt = (resends: number): Effect.Effect<A, E, R> =>
        send.pipe(
          Effect.catchIf(
            (error) => isCreateRefusal(error) && resends < CREATE_REFUSAL_RESENDS,
            () =>
              Effect.sleep(
                Duration.millis(Math.min(2_000 * 2 ** resends, CREATE_REFUSAL_MAX_DELAY_MS)),
              ).pipe(Effect.flatMap(() => attempt(resends + 1))),
          ),
        );
      return attempt(0);
    });
  });

/**
 * Railway throttles volume creation: a new environment that creates many
 * volumes at once is answered `You are creating volumes too quickly`. A
 * throttled create created nothing, so retry it every 5 seconds, up to 10
 * times.
 */
export const waitOutVolumeCreateThrottle = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "RailwayRateLimited",
      times: 10,
      schedule: Schedule.spaced("5 seconds"),
    }),
  );

/**
 * One in-flight environment-config mutation per environment. Railway's
 * own IaC apply is a single `environmentPatchCommit` of the whole desired
 * state. Alchemy splits that across Group / Bucket / ServiceDomain, and
 * `serviceDomainCreate` races those patches — the API answers
 * `Failed to create service domain, please try again`.
 */
const environmentConfigGates = new Map<string, Semaphore.Semaphore>();

export const withEnvironmentConfigLock = <A, E, R>(
  environmentId: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  let gate = environmentConfigGates.get(environmentId);
  if (gate === undefined) {
    gate = Semaphore.makeUnsafe(1);
    environmentConfigGates.set(environmentId, gate);
  }
  return Semaphore.withPermits(gate, 1)(effect);
};
