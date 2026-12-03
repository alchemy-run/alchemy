import { Unowned } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { createBackupName, isVaultOwnedByStack } from "../RecoveryServices/BackupShared.ts";

/** Resource provider namespace of Recovery Services vaults (and ASR). */
export const SITE_RECOVERY_NAMESPACE = "Microsoft.RecoveryServices";

/**
 * Deterministic name for an ASR object: letters, digits, and hyphens,
 * starting with a letter.
 */
export const createSiteRecoveryName = (id: string, maxLength = 60) =>
  createBackupName(id, maxLength);

/** Case-insensitive ARM ID / name equality. */
export const sameName = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/**
 * ASR objects cannot be tagged: they are owned when they are already in
 * state or their vault is tagged for the current stack and stage.
 */
export const ownedOrUnowned = <A extends object>(
  attrs: A,
  inState: boolean,
  subscriptionId: string,
  resourceGroup: string,
  vault: string,
) =>
  Effect.gen(function* () {
    if (inState) return attrs;
    return (yield* isVaultOwnedByStack(subscriptionId, resourceGroup, vault))
      ? attrs
      : Unowned(attrs);
  });

/**
 * Whether every field set in `desired` has the same value in `observed`
 * (fields the service fills in are ignored). Strings compare
 * case-insensitively; arrays element-wise.
 */
export const matchesDesired = (observed: unknown, desired: unknown): boolean => {
  // Secrets compare by value (a bare Redacted has no fields).
  if (Redacted.isRedacted(observed)) observed = Redacted.value(observed);
  if (Redacted.isRedacted(desired)) desired = Redacted.value(desired);
  if (desired === undefined) return true;
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      observed.length === desired.length &&
      desired.every((item, i) => matchesDesired(observed[i], item))
    );
  }
  if (desired !== null && typeof desired === "object") {
    if (observed === null || typeof observed !== "object") return false;
    return Object.entries(desired).every(([key, value]) =>
      matchesDesired((observed as Record<string, unknown>)[key], value),
    );
  }
  if (typeof desired === "string" && typeof observed === "string") {
    return desired.toLowerCase() === observed.toLowerCase();
  }
  return observed === desired;
};

/** Drop `undefined` fields so request bodies only carry what the user set. */
export const compact = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

/**
 * Retry an ASR call while a freshly created vault is still being
 * registered with Site Recovery (typically well under a minute).
 */
export const retryWhileVaultRegistering = <A, E extends { _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (e) => e._tag === "SiteRecoveryVaultNotRegistered",
      schedule: Schedule.spaced("5 seconds"),
      times: 36,
    }),
  );

/**
 * Retry an ASR write rejected with `SiteRecoveryOperationNotStarted`
 * ("Failed to start operation"), which ASR returns while another job on
 * the same vault is starting (e.g. two fabrics created at once) and also
 * for rejected input, so the retry is short: up to 3 minutes, the length
 * of a fabric job. Use it only for writes whose input cannot be invalid.
 */
export const retryWhileVaultBusy = <A, E extends { _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (e) => e._tag === "SiteRecoveryOperationNotStarted",
      schedule: Schedule.spaced("15 seconds"),
      times: 12,
    }),
  );

/**
 * Retry a vault-level ASR write until a fabric created in the same deploy
 * has registered (`SiteRecoveryNoRegisteredServers`, up to ~5 minutes).
 */
export const retryUntilServersRegistered = <A, E extends { _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry({
      while: (e) => e._tag === "SiteRecoveryNoRegisteredServers",
      schedule: Schedule.spaced("10 seconds"),
      times: 30,
    }),
  );

/** Treat `SiteRecoveryNoRegisteredServers` as "nothing to do". */
export const ignoreNoRegisteredServers = <A, E extends { _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (e) => e._tag === "SiteRecoveryNoRegisteredServers",
      () => Effect.void,
    ),
  );
