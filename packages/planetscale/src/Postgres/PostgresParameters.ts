import * as planetscale from "@distilled.cloud/planetscale";
import type { ScopedPlanStatusSession } from "alchemy/Report";
import * as Effect from "effect/Effect";
import { waitForBranchReady } from "../Util.ts";
import { waitForPendingPostgresChanges } from "./PostgresClusterSize.ts";

/**
 * Cluster configuration parameters for a PlanetScale PostgreSQL branch,
 * grouped by parameter namespace (`"pgconf"`, `"pgbouncer"`, `"patroni"`,
 * or any additional namespace PlanetScale supports).
 *
 * Parameter updates are upsert-only: only parameters explicitly declared here
 * are modified, and removing a key from `parameters` leaves it at its current
 * value in PlanetScale until explicitly set to a new value.
 *
 * @see https://planetscale.com/docs/postgres/cluster-configuration
 */
export interface PostgresParameters {
  /** PostgreSQL server configuration (`postgresql.conf`) parameters. */
  pgconf?: Record<string, string>;
  /** Local PgBouncer connection-pooler parameters. */
  pgbouncer?: Record<string, string>;
  /** Patroni high-availability parameters. */
  patroni?: Record<string, string>;
  /** Additional parameter namespaces, if PlanetScale introduces new ones. */
  [namespace: string]: Record<string, string> | undefined;
}

/**
 * Minimal subset of {@link planetscale.PostgresParameter} needed to compute
 * observed values, parameter diffs, and restart detection.
 */
export interface ObservedPostgresParameter {
  readonly namespace: string;
  readonly name: string;
  readonly value: string | null;
  readonly default_value: string | null;
  readonly internal?: boolean;
  readonly restart?: boolean;
}

/**
 * Normalizes PlanetScale's `listParameters` response into a deterministic
 * `{ [namespace]: { [name]: effectiveValue } }` map.
 *
 * Internal (non-configurable) parameters are excluded. Unset parameters
 * (`value: null`) fall back to `default_value ?? ""` so declaring a parameter
 * equal to its default matches the live branch and avoids spurious change
 * requests.
 */
export function observedParameters(
  list: ReadonlyArray<ObservedPostgresParameter>,
): Record<string, Record<string, string>> {
  const byNamespace = new Map<string, Map<string, string>>();
  for (const param of list) {
    if (param.internal) continue;
    let nsMap = byNamespace.get(param.namespace);
    if (!nsMap) {
      nsMap = new Map<string, string>();
      byNamespace.set(param.namespace, nsMap);
    }
    nsMap.set(param.name, param.value ?? param.default_value ?? "");
  }

  const result: Record<string, Record<string, string>> = {};
  for (const namespace of Array.from(byNamespace.keys()).sort((a, b) => a.localeCompare(b))) {
    const nsMap = byNamespace.get(namespace)!;
    const entries: Record<string, string> = {};
    for (const name of Array.from(nsMap.keys()).sort((a, b) => a.localeCompare(b))) {
      entries[name] = nsMap.get(name)!;
    }
    result[namespace] = entries;
  }
  return result;
}

/**
 * Computes the minimal PlanetScale change-request `parameters` delta needed to
 * converge `observed` parameters to `desired`.
 *
 * Updates are upsert-only: only keys declared in `desired` whose value differs
 * from `observed` are included, and omitted keys are left untouched. Returns
 * `undefined` when every declared parameter already matches.
 */
export function diffParameters(
  observed: Readonly<Record<string, Readonly<Record<string, string>>>>,
  desired: PostgresParameters | undefined,
): Record<string, Record<string, string>> | undefined {
  if (!desired) return undefined;

  const delta: Record<string, Record<string, string>> = {};
  for (const namespace of Object.keys(desired).sort((a, b) => a.localeCompare(b))) {
    const desiredNs = desired[namespace];
    if (!desiredNs) continue;
    const observedNs = observed[namespace];
    for (const name of Object.keys(desiredNs).sort((a, b) => a.localeCompare(b))) {
      const value = desiredNs[name];
      if (value === undefined) continue;
      if (observedNs?.[name] !== value) {
        delta[namespace] ??= {};
        delta[namespace][name] = value;
      }
    }
  }

  return Object.keys(delta).length > 0 ? delta : undefined;
}

/**
 * Returns `true` if applying `delta` touches at least one parameter whose
 * PlanetScale metadata reports `restart: true`.
 */
export function parametersRequireRestart(
  list: ReadonlyArray<ObservedPostgresParameter>,
  delta: Readonly<Record<string, Readonly<Record<string, string>>>>,
): boolean {
  for (const param of list) {
    if (!param.restart) continue;
    const nsDelta = delta[param.namespace];
    if (nsDelta && Object.hasOwn(nsDelta, param.name)) {
      return true;
    }
  }
  return false;
}

/**
 * Reads live configurable parameters for a PostgreSQL branch and normalizes
 * them into a deterministic `{ [namespace]: { [name]: value } }` map.
 */
export const fetchPostgresParameters = (organization: string, database: string, branch: string) =>
  planetscale
    .listParameters({
      organization,
      database,
      branch,
      internal: false,
    })
    .pipe(Effect.map(observedParameters));

/**
 * Reconciles desired cluster parameters on a PostgreSQL branch via
 * `updateBranchChangeRequest` and returns the branch's current observed
 * parameters.
 *
 * When `desired` is omitted or every declared parameter already matches its
 * effective live value (`value ?? default_value ?? ""`), no change request is
 * submitted.
 */
export const syncPostgresParameters = Effect.fn(function* ({
  organization,
  database,
  branch,
  desired,
  session,
}: {
  organization: string;
  database: string;
  branch: string;
  desired: PostgresParameters | undefined;
  session?: ScopedPlanStatusSession;
}) {
  const currentList = yield* planetscale.listParameters({
    organization,
    database,
    branch,
    internal: false,
  });
  const current = observedParameters(currentList);
  const delta = diffParameters(current, desired);

  if (!delta) {
    return current;
  }

  yield* waitForPendingPostgresChanges(organization, database, branch, undefined, session);
  if (session) {
    const needsRestart = parametersRequireRestart(currentList, delta);
    yield* session.note(
      needsRestart
        ? `Updating Postgres parameters on branch "${branch}" (requires server restart)...`
        : `Updating Postgres parameters on branch "${branch}"...`,
    );
  }
  const change = yield* planetscale.updateBranchChangeRequest({
    organization,
    database,
    branch,
    parameters: delta,
  });
  yield* waitForPendingPostgresChanges(organization, database, branch, change.id, session);
  yield* waitForBranchReady(organization, database, branch, session);

  return yield* fetchPostgresParameters(organization, database, branch);
});
