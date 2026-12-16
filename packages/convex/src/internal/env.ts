import { createHmac } from "node:crypto";
import * as deployment from "@distilled.cloud/convex/deployment";
import * as Retry from "@distilled.cloud/convex/Retry";
import * as ResponseValidation from "@distilled.cloud/core/response-validation";
import { unwrapRedacted } from "alchemy/Util/data";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import { InvalidConvexProject } from "./bundle/errors.ts";
import { createPolicy, retryRead } from "./retry.ts";

/** Another writer changed the deployment. During cleanup the new code is already live. */
export class ConcurrentPush extends Data.TaggedError("ConcurrentPush")<{
  readonly message: string;
}> {}

type Env = Record<string, string | Redacted.Redacted<string>>;

/** Check names after resolving both records, before hashing or writing either one. */
export const resolveEnv = Effect.fn(function* (env: Env = {}, boundEnv: Env = {}) {
  for (const name of Object.keys(boundEnv)) {
    if (Object.hasOwn(env, name)) {
      return yield* new InvalidConvexProject({
        path: `env.${name}`,
        message: `Environment variable "${name}" is set both in env and by a Layer. Supply it in one place only.`,
      });
    }
  }
  return unwrapRedacted({ ...env, ...boundEnv });
});

const changedValues = (
  observed: Readonly<Record<string, string | undefined>>,
  desired: Readonly<Record<string, string>>,
) =>
  Object.entries(desired)
    .filter(([name, value]) => observed[name] !== value)
    .map(([name, value]) => ({ name, value }));

/**
 * What to send to `update_environment_variables`. Only names in `managed` are
 * ever deleted, so a variable set by hand survives.
 */
export const envChanges = (
  observed: Readonly<Record<string, string | undefined>>,
  desired: Readonly<Record<string, string>>,
  managed: ReadonlyArray<string>,
): EnvChange[] => [
  ...changedValues(observed, desired),
  ...managed
    .filter((name) => !(name in desired) && name in observed)
    .map((name) => ({ name, value: null })),
];

/**
 * A digest of the variables that changes when any of them does. Keyed, because
 * it lands in state, and an unkeyed hash of a short secret can be guessed.
 */
export const envHash = (env: Readonly<Record<string, string>>, key: string) =>
  createHmac("sha256", key)
    .update(JSON.stringify(Object.entries(env).toSorted(([a], [b]) => a.localeCompare(b))))
    .digest("hex");

/** Keep the last written hash of each name so cleanup can recognize later edits. */
export const hashEnvValues = (values: Record<string, string>, salt: Redacted.Redacted<string>) =>
  Record.map(values, (value, name) => envHash({ [name]: value }, Redacted.value(salt)));

export interface EnvChange {
  readonly name: string;
  readonly value: string | null;
}

// An auth config can echo any deployment variable in its diagnostic, even
// during removal or rollback. Keep the SDK tag, never the response or cause.
const envError =
  (operation: string) =>
  <Tag extends string>({ _tag }: { _tag: Tag }) =>
    new Data.Error({
      _tag,
      message: `Convex could not ${operation} environment variables (${_tag}).`,
    });

export const readEnv = () =>
  deployment.listEnvironmentVariables({}).pipe(
    retryRead,
    Effect.provide(ResponseValidation.additionalProperties),
    Effect.mapError(envError("read")),
    Effect.map(({ environmentVariables }) => environmentVariables),
  );

export const writeEnv = (changes: ReadonlyArray<EnvChange>) =>
  deployment
    .updateEnvironmentVariables({ changes: [...changes] })
    // A retry after a lost reply could overwrite a newer edit. Only retry throttling.
    .pipe(Retry.policy(createPolicy), Effect.mapError(envError("update")));

export const checkedRemovals = Effect.fn(function* (
  changes: ReadonlyArray<EnvChange>,
  current: Record<string, string | undefined>,
  expected: Record<string, string>,
  salt: Redacted.Redacted<string>,
  onConflict?: (message: string) => Effect.Effect<void>,
) {
  const safe: EnvChange[] = [];
  for (const change of changes) {
    const { name } = change;
    const value = current[name];
    if (value === undefined) continue;
    if (envHash({ [name]: value }, Redacted.value(salt)) !== expected[name]) {
      const message = `Environment variable ${name} changed outside this deployment. Left it in place.`;
      if (!onConflict) return yield* new ConcurrentPush({ message });
      yield* onConflict(message);
      continue;
    }
    safe.push(change);
  }
  return safe;
});

// Restore only entries that still hold our attempted value. A lost write
// response does not tell us which entries, if any, Convex changed.
export const restoreEnv = Effect.fn(function* (
  changes: ReadonlyArray<EnvChange>,
  desired: Readonly<Record<string, string>>,
) {
  if (!changes.length) return;
  const current = yield* readEnv();
  const safe = changes.filter(({ name }) => current[name] === desired[name]);
  if (safe.length) yield* writeEnv(safe);
});

/** Only names managed by this resource can be removed. */
export const removedEnvNames = (
  managed: ReadonlyArray<string>,
  desired: Readonly<Record<string, unknown>>,
) => managed.filter((name) => !Object.hasOwn(desired, name));

/** The variable writes around one push. */
export interface EnvSyncPlan {
  /** Written before the push: new names and changed values. */
  readonly before: ReadonlyArray<EnvChange>;
  /**
   * Written after a successful push: managed names that left `desired`. The
   * running code may still read them, and Convex refuses to remove a variable
   * that the pushed auth config reads, so they go once the new code is live.
   */
  readonly after: ReadonlyArray<EnvChange>;
  /** Undoes `before`: the earlier value, or null where there was none. */
  readonly restore: ReadonlyArray<EnvChange>;
  /**
   * Names this resource never set that already hold a different value, other
   * than a value the deployment took from its project's defaults.
   */
  readonly foreign: ReadonlyArray<string>;
}

const byName = (a: EnvChange, b: EnvChange) => a.name.localeCompare(b.name);

export const planEnvSync = (
  observed: Readonly<Record<string, string | undefined>>,
  desired: Readonly<Record<string, string>>,
  managed: ReadonlyArray<string>,
  /** The project's default values for this deployment's type. */
  inherited: Readonly<Record<string, string>> = {},
): EnvSyncPlan => {
  const before = changedValues(observed, desired).sort(byName);
  return {
    before,
    after: removedEnvNames(managed, desired)
      .filter((name) => observed[name] !== undefined)
      .map((name) => ({ name, value: null }))
      .toSorted(byName),
    restore: before.map(({ name }) => ({ name, value: observed[name] ?? null })),
    foreign: before
      .filter(
        ({ name }) =>
          !managed.includes(name) &&
          observed[name] !== undefined &&
          observed[name] !== inherited[name],
      )
      .map(({ name }) => name)
      .toSorted(),
  };
};
