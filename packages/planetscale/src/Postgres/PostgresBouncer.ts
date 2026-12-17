import * as planetscale from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { PlanetscaleConflict, pollUntil, waitForBranchReady } from "../Util.ts";
import type { PostgresBranch } from "./PostgresBranch.ts";
import type { PostgresDatabase } from "./PostgresDatabase.ts";

/**
 * Size of a dedicated PgBouncer. Each PgBouncer in the pool runs at this
 * size; see PlanetScale's PgBouncer pricing for the CPU and memory of each.
 */
export type PostgresBouncerSize =
  | "PGB_5"
  | "PGB_10"
  | "PGB_20"
  | "PGB_40"
  | "PGB_80"
  | "PGB_160"
  | (string & {});

/**
 * The servers a dedicated PgBouncer sends queries to.
 *
 * - `primary` — the primary, for writes.
 * - `replica` — the branch's replicas, for read traffic.
 * - `replica_az_affinity` — replicas, preferring one in the client's
 *   availability zone.
 */
export type PostgresBouncerTarget = "primary" | "replica" | "replica_az_affinity";

/**
 * Properties for creating or updating a {@link PostgresBouncer}.
 */
export interface PostgresBouncerProps {
  /**
   * Bouncer name. Clients pick the bouncer by appending `|<name>` to their
   * role's username. PlanetScale can't rename a bouncer, so changing it
   * replaces the bouncer. At most 12 characters. If omitted, a unique name
   * is generated.
   */
  name?: string;

  /**
   * PostgreSQL database — string name or {@link PostgresDatabase} resource.
   */
  database: string | PostgresDatabase;

  /**
   * Branch — string name or {@link PostgresBranch} resource.
   * @default "main"
   */
  branch?: string | PostgresBranch;

  /**
   * Size of each PgBouncer. Updates in place.
   * @default "PGB_5"
   */
  size?: PostgresBouncerSize;

  /**
   * The servers the bouncer sends queries to. Updates in place.
   * @default "primary"
   */
  target?: PostgresBouncerTarget;

  /**
   * Number of PgBouncers in each availability zone. Updates in place.
   * @default 1
   */
  replicasPerCell?: number;

  /**
   * PgBouncer settings, keyed by parameter name, e.g.
   * `{ default_pool_size: "100", max_client_conn: "500" }`. The bouncer
   * converges to exactly this set: a setting left out is reset to
   * PlanetScale's default, including one changed outside Alchemy. Updates
   * in place with a live reload that keeps client connections open.
   */
  parameters?: Record<string, string>;
}

/**
 * Output attributes of a deployed {@link PostgresBouncer}.
 */
export interface PostgresBouncerAttributes {
  /** Unique identifier for the bouncer (stable). */
  id: string;
  /** The bouncer name. */
  name: string;
  /** Size of each PgBouncer. */
  size: string;
  /** The servers the bouncer sends queries to. */
  target: PostgresBouncerTarget;
  /** Number of PgBouncers in each availability zone. */
  replicasPerCell: number;
  /**
   * PgBouncer settings: each declared setting's current value, plus any
   * other setting that differs from its default.
   */
  parameters: Record<string, string>;
  /** Resolved organization slug. */
  organization: string;
  /** Resolved database name. */
  database: string;
  /** Resolved branch name. */
  branch: string;
}

/**
 * A dedicated PgBouncer pool for a PlanetScale Postgres branch.
 *
 * Every branch has a local PgBouncer on each Postgres instance. A
 * dedicated bouncer runs on its own instances, spread across availability
 * zones, so connections survive a primary failover and replica traffic
 * gets pooled too. Clients reach it on port 6432 by appending
 * `|<bouncer-name>` to a role's username; pass the bouncer to a
 * {@link PostgresRole} and its `pooledOrigin` does that for you.
 *
 * ### Creating a Bouncer
 * **Example:** Dedicated bouncer for the primary
 * ```typescript
 * const db = yield* Planetscale.PostgresDatabase("Db", { clusterSize: "PS_40" });
 * const bouncer = yield* Planetscale.PostgresBouncer("Pool", {
 *   database: db,
 *   size: "PGB_20",
 * });
 * ```
 *
 * **Example:** Read replica bouncer in the client's zone
 * ```typescript
 * const reads = yield* Planetscale.PostgresBouncer("Reads", {
 *   database: db,
 *   target: "replica_az_affinity",
 *   size: "PGB_40",
 *   replicasPerCell: 2,
 * });
 * ```
 *
 * **Example:** Tune PgBouncer settings
 * ```typescript
 * const bouncer = yield* Planetscale.PostgresBouncer("Pool", {
 *   database: db,
 *   parameters: { default_pool_size: "50", max_client_conn: "1000" },
 * });
 * ```
 *
 * ### Connecting through a Bouncer
 * **Example:** Route a role's pooled connection through the bouncer
 * ```typescript
 * const role = yield* Planetscale.PostgresRole("App", {
 *   database: db,
 *   inheritedRoles: ["postgres"],
 *   bouncer,
 * });
 * // role.pooledOrigin: port 6432, user "<username>|<bouncer name>"
 * ```
 *
 * @resource
 */
export type PostgresBouncer = Resource<
  "Planetscale.PostgresBouncer",
  PostgresBouncerProps,
  PostgresBouncerAttributes,
  never,
  Providers
>;

/** @resource */
export const PostgresBouncer = Resource<PostgresBouncer>("Planetscale.PostgresBouncer");

export const PostgresBouncerProvider = () =>
  Provider.succeed(PostgresBouncer, {
    stables: ["id", "name", "organization", "database", "branch"],

    diff: Effect.fn(function* ({ id, news, olds, output }) {
      if (!isResolved(news)) return undefined;
      if (
        olds.database &&
        resolveDatabaseName(news.database) !== resolveDatabaseName(olds.database)
      ) {
        return { action: "replace" } as const;
      }
      if (resolveBranchName(news.branch) !== resolveBranchName(olds.branch)) {
        return { action: "replace" } as const;
      }
      const oldName = output?.name ?? (yield* resolveName(id, olds.name));
      if ((yield* resolveName(id, news.name)) !== oldName) {
        return { action: "replace" } as const;
      }
      // Settings changed outside Alchemy while the props stayed the same.
      if (output && attributesDrifted(output, desiredShape(news))) {
        return { action: "update" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      if (!output?.name) return undefined;
      return yield* planetscale
        .getBouncer({
          organization: output.organization,
          database: output.database,
          branch: output.branch,
          bouncer: output.name,
        })
        .pipe(
          Effect.map((bouncer) => buildAttributes(bouncer, output, olds?.parameters)),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { organization: envOrg } = yield* yield* Credentials;
      const organization = resolveDatabaseOrg(news.database) ?? envOrg;
      const database = resolveDatabaseName(news.database);
      const branch = resolveBranchName(news.branch);
      const name = output?.name ?? (yield* resolveName(id, news.name));
      const ref = { organization, database, branch, bouncer: name };
      const context = { organization, database, branch };

      // 1. Observe — bouncers are addressed by name.
      const observed = yield* planetscale
        .getBouncer(ref)
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

      // 2. Ensure — create with the desired shape when missing.
      let live: planetscale.PostgresBouncer;
      if (observed) {
        live = observed;
      } else {
        const branchInfo = yield* planetscale.getBranch({ organization, database, branch });
        if (branchInfo.kind !== "postgresql") {
          return yield* new PlanetscaleConflict({
            message: `Cannot create a PostgresBouncer on MySQL database "${database}". Bouncers are only supported on PostgreSQL.`,
          });
        }
        if (!branchInfo.ready) {
          yield* waitForBranchReady(organization, database, branch);
        }
        live = yield* planetscale.createBouncer({
          organization,
          database,
          branch,
          name,
          // PlanetScale requires a target, so send the documented defaults.
          target: news.target ?? "primary",
          bouncer_size: news.size ?? "PGB_5",
          replicas_per_cell: news.replicasPerCell ?? 1,
        });
      }

      // 3. Sync — size, target, replicas and parameters change through a
      //    resize request, which PlanetScale applies to the running pool.
      const desired = desiredShape(news);
      const delta = diffShape(live, desired);
      if (delta) {
        yield* planetscale.updateBouncerResizeRequest({ ...ref, ...delta });
        live = yield* waitForBouncerShape(ref, desired);
      }

      return buildAttributes(live, context, news.parameters);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* planetscale
        .deleteBouncer({
          organization: output.organization,
          database: output.database,
          branch: output.branch,
          bouncer: output.name,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),

    list: Effect.fn(function* () {
      const { organization } = yield* yield* Credentials;
      const databases = yield* planetscale.listDatabases.pages({ organization }).pipe(
        Stream.runCollect,
        Effect.map((pages) =>
          Array.from(pages).flatMap((page) => page.data.filter((db) => db.kind === "postgresql")),
        ),
      );
      const rows = yield* Effect.forEach(
        databases,
        (db) =>
          planetscale.listBranches.pages({ organization, database: db.name }).pipe(
            Stream.runCollect,
            Effect.map((pages) =>
              Array.from(pages).flatMap((page) =>
                page.data.filter((branch) => branch.kind === "postgresql"),
              ),
            ),
            Effect.catchTag("NotFound", () => Effect.succeed([])),
            Effect.flatMap((branches) =>
              Effect.forEach(
                branches,
                (branch) =>
                  planetscale.listBouncers
                    .items({ organization, database: db.name, branch: branch.name })
                    .pipe(
                      Stream.map((bouncer) =>
                        buildAttributes(bouncer, {
                          organization,
                          database: db.name,
                          branch: branch.name,
                        }),
                      ),
                      Stream.runCollect,
                      Effect.map((chunk) => Array.from(chunk)),
                      // Skip branches this token can't read, so one restricted
                      // branch doesn't hide the others.
                      Effect.catchTags({
                        NotFound: () => Effect.succeed([] as PostgresBouncerAttributes[]),
                        Forbidden: () => Effect.succeed([] as PostgresBouncerAttributes[]),
                      }),
                    ),
                { concurrency: 10 },
              ).pipe(Effect.map((perBranch) => perBranch.flat())),
            ),
          ),
        { concurrency: 10 },
      );
      return rows.flat();
    }),
  });

interface BouncerShape {
  size: string;
  target: PostgresBouncerTarget;
  replicasPerCell: number;
  parameters: Record<string, string>;
}

/** What the bouncer converges to: the props, with unset ones at their defaults. */
const desiredShape = (news: PostgresBouncerProps): BouncerShape => ({
  size: news.size ?? "PGB_5",
  target: news.target ?? "primary",
  replicasPerCell: news.replicasPerCell ?? 1,
  parameters: news.parameters ?? {},
});

/**
 * The PgBouncer settings the bouncer converges on: each declared setting's
 * effective value (`value ?? default_value`), and every undeclared setting
 * whose value differs from its default.
 */
const pgbouncerParameters = (
  bouncer: planetscale.PostgresBouncer,
  declared: Record<string, string>,
): Record<string, string> =>
  Object.fromEntries(
    bouncer.parameters
      .filter(
        (p) =>
          p.namespace === "pgbouncer" &&
          !p.internal &&
          (Object.hasOwn(declared, p.name) || (p.value !== null && p.value !== p.default_value)),
      )
      .map((p) => [p.name, p.value ?? p.default_value ?? ""] as const),
  );

/**
 * The settings that move `observed` to `declared`: declared settings whose
 * value differs, and `null` (reset to default) for every observed setting
 * that isn't declared.
 */
const diffParameters = (
  observed: Record<string, string>,
  declared: Record<string, string>,
): Record<string, string | null> => ({
  ...Object.fromEntries(
    Object.entries(declared).filter(([name, value]) => observed[name] !== value),
  ),
  ...Object.fromEntries(
    Object.keys(observed)
      .filter((name) => !Object.hasOwn(declared, name))
      .map((name) => [name, null] as const),
  ),
});

/** Whether recorded attributes differ from the shape the bouncer converges to. */
const attributesDrifted = (output: PostgresBouncerAttributes, desired: BouncerShape): boolean =>
  output.size !== desired.size ||
  output.target !== desired.target ||
  output.replicasPerCell !== desired.replicasPerCell ||
  Object.keys(diffParameters(output.parameters, desired.parameters)).length > 0;

/**
 * The resize request that moves `live` to `desired`, or `undefined` when it
 * already matches.
 */
const diffShape = (
  live: planetscale.PostgresBouncer,
  desired: BouncerShape,
): Omit<planetscale.UpdateBouncerResizeRequestRequest, keyof BouncerRef> | undefined => {
  const request: Omit<planetscale.UpdateBouncerResizeRequestRequest, keyof BouncerRef> = {};
  if (desired.size !== live.sku.name) {
    request.bouncer_size = desired.size;
  }
  if (desired.target !== live.target) {
    request.target = desired.target;
  }
  if (desired.replicasPerCell !== live.replicas_per_cell) {
    request.replicas_per_cell = desired.replicasPerCell;
  }
  const parameters = diffParameters(
    pgbouncerParameters(live, desired.parameters),
    desired.parameters,
  );
  if (Object.keys(parameters).length > 0) {
    request.parameters = { pgbouncer: parameters };
  }
  return Object.keys(request).length > 0 ? request : undefined;
};

interface BouncerRef {
  organization: string;
  database: string;
  branch: string;
  bouncer: string;
}

/**
 * Polls the bouncer until PlanetScale reports the desired shape. A resize
 * rolls out over a few minutes; the poll is bounded to ~10 minutes.
 */
const waitForBouncerShape = (ref: BouncerRef, desired: BouncerShape) =>
  pollUntil(
    `bouncer "${ref.bouncer}" resized`,
    planetscale.getBouncer(ref),
    (live) => diffShape(live, desired) === undefined,
    Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(120)]),
  );

const buildAttributes = (
  bouncer: planetscale.PostgresBouncer,
  context: { organization: string; database: string; branch: string },
  declared: Record<string, string> = {},
): PostgresBouncerAttributes => ({
  id: bouncer.id,
  name: bouncer.name,
  size: bouncer.sku.name,
  target: bouncer.target,
  replicasPerCell: bouncer.replicas_per_cell,
  parameters: pgbouncerParameters(bouncer, declared),
  organization: context.organization,
  database: context.database,
  branch: context.branch,
});

// Structural shapes for runtime-resolved Resource references.
type DatabaseRef = string | { name: string; organization?: string };
type BranchRef = string | { name: string };

const resolveDatabaseName = (database: string | PostgresDatabase): string => {
  const ref = database as unknown as DatabaseRef;
  return typeof ref === "string" ? ref : ref.name;
};

const resolveDatabaseOrg = (database: string | PostgresDatabase): string | undefined => {
  const ref = database as unknown as DatabaseRef;
  return typeof ref === "string" ? undefined : ref.organization;
};

const resolveBranchName = (branch: string | PostgresBranch | undefined): string => {
  const ref = branch as unknown as BranchRef | undefined;
  return !ref ? "main" : typeof ref === "string" ? ref : ref.name;
};

const resolveName = Effect.fn(function* (id: string, name: string | undefined) {
  // PlanetScale caps bouncer names at 12 characters, too short for the
  // usual app-id-stage prefix, so generated names are `b` + instance id.
  return (
    name ??
    (yield* createPhysicalName({
      id,
      prefix: "b",
      suffixLength: 11,
      lowercase: true,
      maxLength: 12,
    }))
  );
});
