import * as machines from "@distilled.cloud/fly-io/machines";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import {
  clusterIdOf,
  listOwnedClusterIds,
  resolveClusterProps,
  type PostgresClusterRef,
} from "./internal/PostgresSubresource.ts";
import { createFlyVolumeName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import { DEFAULT_POSTGRES_DATABASE, type Postgres } from "./Postgres.ts";
import type { Providers } from "./Providers.ts";

const SYSTEM_DATABASES = new Set([DEFAULT_POSTGRES_DATABASE, "postgres", "template0", "template1"]);

export interface PostgresDatabaseProps {
  /**
   * Parent {@link Postgres} cluster. Changing it replaces the database.
   */
  cluster: PostgresClusterRef;
  /**
   * Database name inside the cluster. If omitted, a unique name is generated
   * from the stack, stage, and logical ID. Cannot be a built-in database
   * (`fly-db`, `postgres`). Changing it replaces the database.
   */
  name?: string;
}

export type PostgresDatabase = Resource<
  "Fly.PostgresDatabase",
  PostgresDatabaseProps,
  {
    /** Parent Managed Postgres cluster id. */
    clusterId: string;
    /** Database name inside the cluster. */
    name: string;
  },
  never,
  Providers,
  PostgresDatabaseLookup
>;

/**
 * Props for {@link PostgresDatabase.lookup}: find a database inside a
 * Managed Postgres cluster this stack doesn't manage.
 */
export interface PostgresDatabaseLookup {
  /** Parent Managed Postgres cluster id. */
  clusterId: string;
  /** Database name. */
  name: string;
}

export class PostgresSystemDatabaseError extends Data.TaggedError(
  "Fly.PostgresSystemDatabaseError",
)<{
  clusterId: string;
  databaseName: string;
}> {
  override get message() {
    return `Refusing to manage or delete Fly Managed Postgres built-in database '${this.databaseName}' on cluster '${this.clusterId}'.`;
  }
}

const PostgresDatabaseResource = Resource<PostgresDatabase>("Fly.PostgresDatabase");

/**
 * A database inside a Fly {@link Postgres} Managed Postgres cluster.
 *
 * Fly's built-in `fly-db` and Postgres system databases (`postgres`,
 * `template0`, `template1`) are protected and cannot be managed or deleted
 * by this resource.
 *
 * ### Create a database
 * Pass the parent {@link Postgres} cluster. Alchemy generates a unique name
 * unless you specify one.
 *
 * **Example:** Named database
 * ```typescript
 * const db = yield* Fly.Postgres("Cluster", { region: "iad", plan: "dev-256" });
 * const appDb = yield* Fly.PostgresDatabase("AppDb", {
 *   cluster: db,
 *   name: "analytics",
 * });
 * ```
 *
 * :::caution[Changing `cluster` or `name` replaces the database]
 * A new database is created and the old database is deleted. Data is not
 * copied.
 * :::
 *
 * ### Look up an existing database
 * **Example:** Reference an existing database
 * ```typescript
 * const existing = Fly.PostgresDatabase.lookup({
 *   clusterId: "pg-cluster-id",
 *   name: "analytics",
 * });
 * ```
 *
 * @resource
 * @product Postgres
 */
export const PostgresDatabase: typeof PostgresDatabaseResource = Object.assign(
  (
    id: string,
    props: PostgresDatabaseProps | Effect.Effect<PostgresDatabaseProps, never, Providers>,
  ) => PostgresDatabaseResource(id, resolveClusterProps(props)),
  PostgresDatabaseResource,
);

const assertNotSystemDatabase = (clusterId: string, databaseName: string) =>
  SYSTEM_DATABASES.has(databaseName)
    ? Effect.fail(new PostgresSystemDatabaseError({ clusterId, databaseName }))
    : Effect.void;

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return name;
    if (existing !== undefined) return existing;
    return yield* createFlyVolumeName(id);
  });

const listDatabases = (clusterId: string) =>
  machines.listPostgresDatabases({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => res.data ?? []),
    Effect.catchTag(["NotFound", "Gone"], () => Effect.succeed([] as machines.PostgresDatabase[])),
  );

const getDatabaseByName = (clusterId: string, name: string) =>
  listDatabases(clusterId).pipe(Effect.map((rows) => rows.find((row) => row.name === name)));

export const PostgresDatabaseProvider = () =>
  Provider.succeed(PostgresDatabase, {
    stables: ["clusterId", "name"],
    nuke: { dependsOn: ["Fly.Postgres"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (
        news === undefined ||
        output === undefined ||
        Output.isExpr(news) ||
        Config.isConfig(news)
      ) {
        return undefined;
      }
      // TypeScript cannot narrow Input<PostgresDatabaseProps> to per-field Inputs after Output.isExpr / Config.isConfig.
      const fields = news as { cluster?: Input<Postgres>; name?: Input<string> };
      if (fields.cluster !== undefined && !isResolved(fields.cluster)) {
        return { action: "replace" as const };
      }
      const nextCluster = fields.cluster !== undefined ? clusterIdOf(fields.cluster) : undefined;
      if (nextCluster !== undefined && nextCluster !== output.clusterId) {
        return { action: "replace" as const };
      }
      const nextName =
        fields.name !== undefined && isResolved(fields.name) ? fields.name : undefined;
      if (nextName !== undefined && nextName !== output.name) {
        return { action: "replace" as const };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ clusterId, name }) {
      const found = yield* getDatabaseByName(clusterId, name);
      return found?.name === undefined ? undefined : { clusterId, name: found.name };
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const clusterId =
        output?.clusterId ?? (olds !== undefined ? clusterIdOf(olds.cluster) : undefined);
      if (clusterId === undefined) return undefined;
      const name = yield* resolveName(id, olds?.name, output?.name);
      yield* assertNotSystemDatabase(clusterId, name);
      const found = yield* getDatabaseByName(clusterId, name);
      if (found?.name === undefined) return undefined;
      const attrs = { clusterId, name: found.name };
      if (output !== undefined) return attrs;
      if (previous?.clusterId === clusterId && previous.name === name) return attrs;
      return matchesAlchemyPhysicalName(name) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const clusterIds = yield* listOwnedClusterIds();
      const rows = yield* Effect.forEach(
        clusterIds,
        (clusterId) =>
          listDatabases(clusterId).pipe(
            Effect.map((dbs) =>
              dbs.flatMap((db) =>
                db.name !== undefined &&
                !SYSTEM_DATABASES.has(db.name) &&
                matchesAlchemyPhysicalName(db.name)
                  ? [{ clusterId, name: db.name }]
                  : [],
              ),
            ),
          ),
        { concurrency: 4 },
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as PostgresDatabaseProps);
      const clusterId = clusterIdOf(props.cluster) ?? output?.clusterId;
      if (clusterId === undefined) {
        return yield* Effect.die("PostgresDatabase requires a resolved Fly.Postgres cluster");
      }
      const name = yield* resolveName(id, props.name, output?.name);
      yield* assertNotSystemDatabase(clusterId, name);

      let current = yield* getDatabaseByName(clusterId, name);
      if (
        (output === undefined || output.clusterId !== clusterId || output.name !== name) &&
        current !== undefined &&
        !matchesAlchemyPhysicalName(name)
      ) {
        return yield* new OwnedBySomeoneElse({
          resourceType: "Fly.PostgresDatabase",
          logicalId: id,
          physicalName: `${clusterId}/${name}`,
          message: `Fly Postgres database '${name}' on cluster '${clusterId}' already exists. Re-run with --adopt to take it over.`,
        });
      }

      if (current === undefined) {
        const created = yield* machines.createPostgresDatabase({
          postgres_cluster_id: clusterId,
          name,
        });
        current = created.data ?? { name };
      }

      return { clusterId, name: current.name ?? name };
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.clusterId.length === 0 || output.name.length === 0) return;
      yield* assertNotSystemDatabase(output.clusterId, output.name);
      yield* machines
        .deletePostgresDatabase({
          postgres_cluster_id: output.clusterId,
          database_name: output.name,
        })
        .pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void));
    }),
  });
