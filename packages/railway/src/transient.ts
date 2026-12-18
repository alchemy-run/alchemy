import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import {
  currentCredentialsDigest,
  RailwayClientState,
  withCreateGate,
  withVolumeCreateGate,
} from "./internal/clientState.ts";

/** Railway allows one project create and one environment create per 30 seconds per workspace. */
const CREATE_WINDOW_MS = 31_000;

const isCreateRefusal = (error: { readonly _tag: string; readonly retryAfter?: number }) =>
  error._tag === "RailwayRateLimited" && error.retryAfter === undefined;

/** The most a create waits on refusals in total, beyond this process's own spacing. */
const CREATE_REFUSAL_BUDGET_MS = 120_000;

/** At most 8 sends of one create. */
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
      const attempt = (resends: number, waited: number): Effect.Effect<A, E, R> => {
        const wait = Math.min(2_000 * 2 ** resends, 30_000, CREATE_REFUSAL_BUDGET_MS - waited);
        return send.pipe(
          Effect.catchIf(
            (error) => isCreateRefusal(error) && resends < CREATE_REFUSAL_RESENDS && wait > 0,
            () =>
              Effect.sleep(Duration.millis(wait)).pipe(
                Effect.flatMap(() => attempt(resends + 1, waited + wait)),
              ),
          ),
        );
      };
      return attempt(0, 0);
    });
  });

/**
 * Railway refuses a burst of volume creates (`You are creating volumes too
 * quickly`), and the refusal creates nothing, so only it is resent: up to 4
 * times, 2, 4, 8 and 16 seconds apart (30 seconds in all). The gate is held
 * while waiting, so other volume creates under the same credentials don't add
 * to the burst.
 */
export const waitOutVolumeCreateThrottle = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const digest = yield* currentCredentialsDigest;
    return yield* withVolumeCreateGate(
      digest,
      effect.pipe(
        Effect.retry({
          while: isCreateRefusal,
          schedule: Schedule.exponential("2 seconds"),
          times: 4,
        }),
      ),
    );
  });

/**
 * One in-flight environment-config mutation per environment. Railway's
 * own IaC apply is a single `environmentPatchCommit` of the whole desired
 * state. Alchemy splits that across Group / Bucket / ServiceDomain, and
 * `serviceDomainCreate` races those patches — the API answers
 * `Failed to create service domain, please try again`.
 */
export const withEnvironmentConfigLock = <A, E, R>(
  environmentId: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.serviceOption(RailwayClientState).pipe(
    Effect.flatMap((state) =>
      Option.isSome(state) ? state.value.withEnvironmentConfigLock(environmentId, effect) : effect,
    ),
  );
