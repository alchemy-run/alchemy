import type { GraphQLTransportError } from "@distilled.cloud/core/graphql";
import { Credentials } from "@distilled.cloud/railway";
import { reveal } from "alchemy/Util/Redaction";
import { sha256 } from "alchemy/Util/sha256";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { RailwayEnvironment } from "./Environment.ts";

/** Railway allows one project create and one environment create per 30 seconds per workspace. */
const CREATE_WINDOW_MS = 31_000;

/** The most a create waits on refusals in total, beyond this process's own spacing. */
const CREATE_REFUSAL_BUDGET_SECONDS = 120;

/** At most 8 sends of one create. */
const CREATE_REFUSAL_RESENDS = 7;

const SHORT_RATE_LIMIT_MAX_SECONDS = 31;
const VOLUME_THROTTLE_RESENDS = 4;
const VOLUME_THROTTLE_BUDGET_SECONDS = 30;

const DELETE_WAIT_BUDGET_SECONDS = 55;
const DELETE_RATE_LIMIT_RESENDS = 8;
const DELETE_GATEWAY_RESENDS = 2;

const isTransportError = <E extends { readonly _tag: string }>(
  error: E,
): error is E & GraphQLTransportError => error._tag === "GraphQLTransportError";

const isOutcomeUnknown = <E extends { readonly _tag: string }>(
  error: E,
): error is E & GraphQLTransportError =>
  isTransportError(error) && (error.status === undefined || error.status >= 500);

const credentialDigest: Effect.Effect<string | undefined> = Effect.gen(function* () {
  const credentials = yield* Effect.serviceOption(Credentials);
  if (Option.isNone(credentials)) return undefined;
  const resolved = yield* credentials.value;
  return yield* sha256(`${resolved.apiBaseUrl}\0${resolved.tokenKind}\0${reveal(resolved.token)}`);
});

const makeBoundedMap = <V>(capacity: number) => {
  const entries = new Map<string, V>();
  return {
    get: (key: string): V | undefined => entries.get(key),
    set: (key: string, value: V): void => {
      if (!entries.has(key) && entries.size >= capacity) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(key, value);
    },
  };
};

const makeKeyedLock = () => {
  const gates = new Map<string, { readonly sem: Semaphore.Semaphore; active: number }>();
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const existing = gates.get(key);
        if (existing !== undefined) {
          existing.active += 1;
          return existing.sem;
        }
        const sem = Semaphore.makeUnsafe(1);
        gates.set(key, { sem, active: 1 });
        return sem;
      }),
      (sem) => Semaphore.withPermits(sem, 1)(effect),
      () =>
        Effect.sync(() => {
          const entry = gates.get(key);
          if (entry === undefined) return;
          if (entry.active <= 1) {
            gates.delete(key);
          } else {
            entry.active -= 1;
          }
        }),
    );
};

/**
 * Resolve an explicit workspace id or read the cached ambient
 * `RailwayEnvironment` workspace id without propagating non-interrupt errors.
 */
export const resolveAmbientWorkspaceId = (
  workspaceId?: string,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (workspaceId !== undefined && workspaceId.length > 0) return workspaceId;
    const envOption = yield* Effect.serviceOption(RailwayEnvironment);
    if (Option.isNone(envOption)) return undefined;
    const resolved = yield* Effect.exit(envOption.value);
    if (Exit.isFailure(resolved)) {
      if (Cause.hasInterruptsOnly(resolved.cause)) {
        return yield* Effect.failCause(resolved.cause);
      }
      return undefined;
    }
    return resolved.value.workspaceId.length > 0 ? resolved.value.workspaceId : undefined;
  });

/**
 * Compute wait seconds for a retryable `RailwayRateLimited` failure:
 * - Short `Retry-After` (`0 <= retryAfter <= 31`): wait at least `1s`.
 * - Burst refusal (`retryAfter === undefined`): exponential backoff (`2, 4, 8, 16, 30s`).
 * - Long quota wall (`retryAfter > 31`) or invalid value: `undefined` (fail fast).
 */
const shortRateLimitWaitSeconds = (
  error: { readonly _tag: string; readonly retryAfter?: unknown },
  resends: number,
): number | undefined => {
  if (error._tag !== "RailwayRateLimited") return undefined;
  if (error.retryAfter === undefined) {
    return Math.min(2 * 2 ** resends, 30);
  }
  if (
    typeof error.retryAfter !== "number" ||
    !Number.isFinite(error.retryAfter) ||
    error.retryAfter < 0 ||
    error.retryAfter > SHORT_RATE_LIMIT_MAX_SECONDS
  ) {
    return undefined;
  }
  return Math.max(1, error.retryAfter);
};

const retryShortRateLimitWithBudget = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
  maxResends: number,
  budgetSeconds: number,
): Effect.Effect<A, E, R> => {
  const attempt = (resends: number, waited: number): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.catchIf(
        (error) => {
          if (resends >= maxResends) return false;
          const wait = shortRateLimitWaitSeconds(error, resends);
          return wait !== undefined && waited + wait <= budgetSeconds;
        },
        (error) => {
          const wait = shortRateLimitWaitSeconds(error, resends) ?? 1;
          return Effect.sleep(Duration.seconds(wait)).pipe(
            Effect.andThen(() => attempt(resends + 1, waited + wait)),
          );
        },
      ),
    );
  return attempt(0, 0);
};

const createGateScope = (workspaceId?: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const resolved = yield* resolveAmbientWorkspaceId(workspaceId);
    if (resolved !== undefined) return `workspace:${resolved}`;
    return (yield* credentialDigest) ?? "no-credentials";
  });

const createGateLock = makeKeyedLock();
const createAcceptedAt = makeBoundedMap<number>(128);
const volumeCreateLock = makeKeyedLock();
const environmentConfigLock = makeKeyedLock();

export type CreateGateBucket = "project" | "environment";

/**
 * Serializes `projectCreate` or `environmentCreate` calls within their
 * independent 30-second workspace creation windows keyed by workspace id
 * (falling back to credential digest when no workspace id is available),
 * 31 seconds apart per bucket, resending only unambiguous rate-limit refusals
 * (short `retryAfter <= 31` or burst refusals without `retryAfter`; long quota
 * walls fail fast). Other mutation failures propagate so an ambiguous create
 * is never replayed.
 */
export const waitOutCreateRateLimit = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
  bucket: CreateGateBucket = "project",
  workspaceId?: string,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const scope = yield* createGateScope(workspaceId);
    const key = `${scope}:${bucket}`;
    return yield* createGateLock(
      key,
      Effect.suspend(() => {
        const send = Effect.gen(function* () {
          const previous = createAcceptedAt.get(key);
          if (previous !== undefined) {
            const now = yield* Clock.currentTimeMillis;
            if (now >= previous) {
              const wait = previous + CREATE_WINDOW_MS - now;
              if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
            }
          }
          const result = yield* effect;
          const acceptedAt = yield* Clock.currentTimeMillis;
          createAcceptedAt.set(key, acceptedAt);
          return result;
        });
        return retryShortRateLimitWithBudget(
          send,
          CREATE_REFUSAL_RESENDS,
          CREATE_REFUSAL_BUDGET_SECONDS,
        );
      }),
    );
  });

/**
 * Railway refuses a burst of volume creates (`You are creating volumes too
 * quickly`), and the refusal creates nothing, so short `RailwayRateLimited`
 * refusals (`retryAfter <= 31` or burst refusals without `retryAfter`; hourly
 * quota walls fail fast) are resent up to 4 times within 30 seconds. The gate
 * is held while waiting, so other volume creates under the same credentials
 * don't add to the burst.
 */
export const waitOutVolumeCreateThrottle = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  credentialDigest.pipe(
    Effect.flatMap((digest) =>
      volumeCreateLock(
        digest ?? "no-credentials",
        retryShortRateLimitWithBudget(
          effect,
          VOLUME_THROTTLE_RESENDS,
          VOLUME_THROTTLE_BUDGET_SECONDS,
        ),
      ),
    ),
  );

/**
 * Resends a delete refused with `RailwayRateLimited` whose reset is at most 31
 * seconds away (or a burst refusal without `retryAfter`), after waiting for
 * that reset; at most 8 times and 55 seconds in all. Long quota walls fail fast.
 */
export const retryShortRateLimit =
  <
    Args extends Array<unknown>,
    A,
    E extends { readonly _tag: string; readonly retryAfter?: number },
    R,
  >(
    send: (...args: Args) => Effect.Effect<A, E, R>,
  ) =>
  (...args: Args): Effect.Effect<A, E, R> =>
    retryShortRateLimitWithBudget(
      send(...args),
      DELETE_RATE_LIMIT_RESENDS,
      DELETE_WAIT_BUDGET_SECONDS,
    );

/**
 * Send a delete, and resend it after a live-reproduced gateway failure,
 * no-response transport drop, or `RailwayRequestProcessingError` only while
 * `absent` confirms the resource is still present. Returns `send`'s result on
 * success, or `undefined` when `absent` confirms deletion after an ambiguous
 * failure.
 */
export const deleteWithGatewayRetry = <
  A,
  E extends { readonly _tag: string },
  R,
  E2 extends { readonly _tag: string } = never,
  R2 = never,
>(
  send: Effect.Effect<A, E, R>,
  absent: Effect.Effect<boolean, E2, R2>,
): Effect.Effect<A | undefined, E, R | R2> => {
  const goneAfterWaiting = absent.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (gone) => gone,
      times: 3,
    }),
  );
  const attempt = (resends: number): Effect.Effect<A | undefined, E, R | R2> =>
    send.pipe(
      Effect.catchIf(
        // Live concurrent deletes can hit 5xx/no-response or transient RailwayRequestProcessingError.
        (error) => isOutcomeUnknown(error) || error._tag === "RailwayRequestProcessingError",
        (error) =>
          Effect.gen(function* () {
            const looked = yield* Effect.result(goneAfterWaiting);
            if (Result.isFailure(looked)) return yield* Effect.fail(error);
            if (looked.success) return undefined;
            if (resends >= DELETE_GATEWAY_RESENDS) return yield* Effect.fail(error);
            return yield* attempt(resends + 1);
          }),
      ),
    );
  return attempt(0);
};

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
): Effect.Effect<A, E, R> => environmentConfigLock(environmentId, effect);
