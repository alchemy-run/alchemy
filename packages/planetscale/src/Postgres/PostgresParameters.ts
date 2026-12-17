import * as planetscale from "@distilled.cloud/planetscale";
import type { ScopedPlanStatusSession } from "alchemy/Report";
import * as Effect from "effect/Effect";
import { waitForBranchReady } from "../Util.ts";
import { waitForPendingPostgresChanges } from "./PostgresClusterSize.ts";

/**
 * A cluster parameter value. Numbers are sent as their decimal string and
 * booleans as `"on"` / `"off"`, the form PostgreSQL reports them in. Write
 * values with units as strings (`"16MB"`, `"30s"`).
 */
export type PostgresParameterValue = string | number | boolean;

/**
 * Cluster configuration parameters for a PlanetScale PostgreSQL branch,
 * grouped by namespace. Names are the parameter names PlanetScale lists for
 * the branch (`work_mem`, `default_pool_size`, …).
 *
 * The branch converges to exactly this set: every declared parameter takes
 * the declared value, and every other changeable parameter is reset to
 * PlanetScale's default for the cluster size, including parameters changed
 * outside Alchemy. Omitting `parameters` resets all of them.
 *
 * @see https://planetscale.com/docs/postgres/cluster-configuration
 */
export interface PostgresParameters {
  /** PostgreSQL server configuration (`postgresql.conf`) parameters. */
  pgconf?: Record<string, PostgresParameterValue>;
  /** The branch's local PgBouncer connection-pooler parameters. */
  pgbouncer?: Record<string, PostgresParameterValue>;
  /** Patroni high-availability parameters. */
  patroni?: Record<string, PostgresParameterValue>;
}

/**
 * Live parameter values recorded on a branch's attributes: each declared
 * parameter's effective value, plus every other parameter that differs from
 * its default.
 */
export type ObservedPostgresParameters = {
  [namespace in planetscale.PostgresParameterNamespace]?: Record<string, string>;
};

type ParameterDelta = {
  [namespace in planetscale.PostgresParameterNamespace]?: Record<string, string | null>;
};

const namespaces = ["pgconf", "pgbouncer", "patroni"] as const;

const toWire = (value: PostgresParameterValue): string =>
  typeof value === "boolean" ? (value ? "on" : "off") : String(value);

const declaredValue = (
  declared: PostgresParameters | undefined,
  namespace: planetscale.PostgresParameterNamespace,
  name: string,
): string | undefined => {
  const value = declared?.[namespace]?.[name];
  return value === undefined ? undefined : toWire(value);
};

/**
 * Records the parameters a branch converges on: each declared parameter's
 * effective value (`value ?? default_value`), and every undeclared parameter
 * whose value differs from its default.
 */
const observedParameters = (
  list: ReadonlyArray<planetscale.PostgresParameter>,
  declared: PostgresParameters | undefined,
): ObservedPostgresParameters => {
  const observed: ObservedPostgresParameters = {};
  for (const param of list) {
    if (param.internal) continue;
    const effective = param.value ?? param.default_value ?? "";
    const isDeclared = declaredValue(declared, param.namespace, param.name) !== undefined;
    if (isDeclared || (param.value !== null && param.value !== param.default_value)) {
      (observed[param.namespace] ??= {})[param.name] = effective;
    }
  }
  return observed;
};

/**
 * The change request that converges `observed` on `declared`: declared
 * parameters whose value differs, and `null` (reset to default) for every
 * observed parameter that isn't declared. `undefined` when nothing differs.
 */
const diffParameters = (
  observed: ObservedPostgresParameters,
  declared: PostgresParameters | undefined,
): ParameterDelta | undefined => {
  const delta: ParameterDelta = {};
  for (const namespace of namespaces) {
    const observedNs = observed[namespace] ?? {};
    for (const [name, value] of Object.entries(declared?.[namespace] ?? {})) {
      if (value === undefined) continue;
      const wire = toWire(value);
      if (observedNs[name] !== wire) (delta[namespace] ??= {})[name] = wire;
    }
    for (const name of Object.keys(observedNs)) {
      if (declaredValue(declared, namespace, name) === undefined) {
        (delta[namespace] ??= {})[name] = null;
      }
    }
  }
  return Object.keys(delta).length > 0 ? delta : undefined;
};

/**
 * Whether the parameters recorded in `observed` differ from `declared`, so a
 * plan updates the branch to converge them.
 */
export const parametersDrifted = (
  observed: ObservedPostgresParameters | undefined,
  declared: PostgresParameters | undefined,
): boolean => observed !== undefined && diffParameters(observed, declared) !== undefined;

const requiresRestart = (
  list: ReadonlyArray<planetscale.PostgresParameter>,
  delta: ParameterDelta,
): boolean =>
  list.some((param) => param.restart && Object.hasOwn(delta[param.namespace] ?? {}, param.name));

/**
 * Reads the parameters a branch converges on (see {@link observedParameters}).
 */
export const fetchPostgresParameters = (
  organization: string,
  database: string,
  branch: string,
  declared: PostgresParameters | undefined,
) =>
  planetscale
    .listParameters({ organization, database, branch, internal: false })
    .pipe(Effect.map((list) => observedParameters(list, declared)));

/**
 * Converges a branch's changeable parameters on `declared` with one change
 * request, skipped when nothing differs, and returns the observed result.
 */
export const syncPostgresParameters = Effect.fn(function* ({
  organization,
  database,
  branch,
  declared,
  session,
}: {
  organization: string;
  database: string;
  branch: string;
  declared: PostgresParameters | undefined;
  session: ScopedPlanStatusSession;
}) {
  const list = yield* planetscale.listParameters({
    organization,
    database,
    branch,
    internal: false,
  });
  const delta = diffParameters(observedParameters(list, declared), declared);
  if (!delta) return observedParameters(list, declared);

  yield* waitForPendingPostgresChanges(organization, database, branch, undefined, session);
  yield* session.note(
    requiresRestart(list, delta)
      ? `Updating Postgres parameters on branch "${branch}" (requires server restart)...`
      : `Updating Postgres parameters on branch "${branch}"...`,
  );
  const change = yield* planetscale.updateBranchChangeRequest({
    organization,
    database,
    branch,
    parameters: delta,
  });
  yield* waitForPendingPostgresChanges(organization, database, branch, change.id, session);
  yield* waitForBranchReady(organization, database, branch, session);

  return yield* fetchPostgresParameters(organization, database, branch, declared);
});
