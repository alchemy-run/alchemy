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
  resolveClusterProps,
  type PostgresClusterRef,
} from "./internal/PostgresSubresource.ts";
import { DEFAULT_POSTGRES_DATABASE } from "./Postgres.ts";
import type { Providers } from "./Providers.ts";

export interface PostgresExtensionProps {
  /**
   * Parent {@link Postgres} cluster. Changing it replaces the extension.
   */
  cluster: PostgresClusterRef;
  /**
   * Database to enable the extension in. Changing it replaces the extension.
   *
   * @default "fly-db"
   */
  database?: string;
  /**
   * Postgres extension name (for example `uuid-ossp`, `postgis`, `pg_trgm`).
   * PostGIS extensions require a cluster created with `postgis: true`.
   * Changing it replaces the extension.
   */
  name: string;
  /**
   * Schema to install the extension into. Defaults to the database's default
   * schema. Changing it replaces the extension.
   */
  schema?: string;
  /**
   * Create `schema` first if it does not exist.
   *
   * @default false
   */
  createSchema?: boolean;
  /**
   * Drop dependent objects (`CASCADE`) when disabling the extension on delete.
   *
   * @default false
   */
  forceDisable?: boolean;
}

export type PostgresExtension = Resource<
  "Fly.PostgresExtension",
  PostgresExtensionProps,
  {
    /** Parent Managed Postgres cluster id. */
    clusterId: string;
    /** Database the extension is enabled in. */
    database: string;
    /** Extension name. */
    name: string;
    /** Installed extension version. */
    version: string | undefined;
    /** Schema the extension is installed into. */
    schema: string | undefined;
    /** Whether Fly marks this as a system extension. */
    system: boolean;
  },
  never,
  Providers,
  PostgresExtensionLookup
>;

/**
 * Props for {@link PostgresExtension.lookup}: find an installed extension
 * inside a Managed Postgres database this stack doesn't manage.
 */
export interface PostgresExtensionLookup {
  /** Parent Managed Postgres cluster id. */
  clusterId: string;
  /**
   * Database name.
   *
   * @default "fly-db"
   */
  database?: string;
  /** Extension name. */
  name: string;
}

export class PostgresSystemExtensionError extends Data.TaggedError(
  "Fly.PostgresSystemExtensionError",
)<{
  clusterId: string;
  database: string;
  extensionName: string;
}> {
  override get message() {
    return `Refusing to manage or disable system Postgres extension '${this.extensionName}' in database '${this.database}' on cluster '${this.clusterId}'.`;
  }
}

const PostgresExtensionResource = Resource<PostgresExtension>("Fly.PostgresExtension");

/**
 * A Postgres extension enabled in a database on a Fly {@link Postgres}
 * cluster.
 *
 * System extensions (`system: true`, such as `plpgsql`) are protected and
 * cannot be managed or disabled. PostGIS extensions require a cluster created
 * with `postgis: true`.
 *
 * ### Enable an extension
 * **Example:** Enable `uuid-ossp` in the default database
 * ```typescript
 * const db = yield* Fly.Postgres("Cluster", { region: "iad", plan: "dev-256" });
 * const uuid = yield* Fly.PostgresExtension("UuidOssp", {
 *   cluster: db,
 *   name: "uuid-ossp",
 * });
 * ```
 *
 * :::caution[Changing `cluster`, `database`, `name`, or `schema` replaces the extension]
 * Changing `schema` disables the old installation first before enabling the
 * extension in the new schema.
 * :::
 *
 * ### Enable PostGIS
 * **Example:** Enable `postgis` on a PostGIS-enabled cluster
 * ```typescript
 * const db = yield* Fly.Postgres("GeoCluster", {
 *   region: "iad",
 *   plan: "dev-256",
 *   postgis: true,
 * });
 * const postgis = yield* Fly.PostgresExtension("Postgis", {
 *   cluster: db,
 *   name: "postgis",
 * });
 * ```
 *
 * ### Look up an installed extension
 * **Example:** Reference an installed extension
 * ```typescript
 * const existing = Fly.PostgresExtension.lookup({
 *   clusterId: "pg-cluster-id",
 *   name: "uuid-ossp",
 * });
 * ```
 *
 * @resource
 * @product Postgres
 */
export const PostgresExtension: typeof PostgresExtensionResource = Object.assign(
  (
    id: string,
    props: PostgresExtensionProps | Effect.Effect<PostgresExtensionProps, never, Providers>,
  ) => PostgresExtensionResource(id, resolveClusterProps(props)),
  PostgresExtensionResource,
);

const getExtension = (clusterId: string, database: string, name: string) =>
  machines
    .listPostgresExtensions({
      postgres_cluster_id: clusterId,
      database_name: database,
    })
    .pipe(
      Effect.map((res) => (res.data ?? []).find((ext) => ext.name === name)),
      Effect.catchTag(["NotFound", "Gone"], () => Effect.undefined),
    );

const toAttrs = (
  clusterId: string,
  database: string,
  ext: machines.PostgresExtension,
): PostgresExtension["Attributes"] => ({
  clusterId,
  database,
  name: ext.name ?? "",
  version: ext.installed?.version,
  schema: ext.installed?.schema,
  system: ext.system === true,
});

export const PostgresExtensionProvider = () =>
  Provider.succeed(PostgresExtension, {
    stables: ["clusterId", "database", "name"],
    nuke: { dependsOn: ["Fly.Postgres", "Fly.PostgresDatabase"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (
        news === undefined ||
        output === undefined ||
        Output.isExpr(news) ||
        Config.isConfig(news)
      ) {
        return undefined;
      }
      // TypeScript cannot narrow Input<PostgresExtensionProps> to per-field Inputs after Output.isExpr / Config.isConfig.
      const fields = news as {
        [K in keyof PostgresExtensionProps]?: Input<PostgresExtensionProps[K]>;
      };
      if (fields.cluster !== undefined && !isResolved(fields.cluster)) {
        return { action: "replace" as const };
      }
      const nextCluster = fields.cluster !== undefined ? clusterIdOf(fields.cluster) : undefined;
      if (nextCluster !== undefined && nextCluster !== output.clusterId) {
        return { action: "replace" as const };
      }
      if (fields.database !== undefined && !isResolved(fields.database)) {
        return { action: "replace" as const };
      }
      const nextDatabase = fields.database ?? DEFAULT_POSTGRES_DATABASE;
      if (nextDatabase !== output.database) {
        return { action: "replace" as const };
      }
      const nextName =
        fields.name !== undefined && isResolved(fields.name) ? fields.name : undefined;
      if (nextName !== undefined && nextName !== output.name) {
        return { action: "replace" as const };
      }
      const nextSchema =
        fields.schema !== undefined && isResolved(fields.schema) ? fields.schema : undefined;
      const schemaCleared = olds?.schema !== undefined && fields.schema === undefined;
      if ((nextSchema !== undefined && nextSchema !== output.schema) || schemaCleared) {
        // Extensions are unique per (cluster, database, name); drop before re-enabling in a new schema.
        return { action: "replace" as const, deleteFirst: true };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ clusterId, database, name }) {
      const db = database ?? DEFAULT_POSTGRES_DATABASE;
      const found = yield* getExtension(clusterId, db, name);
      if (found?.installed === undefined || found.installed === null) return undefined;
      return toAttrs(clusterId, db, found);
    }),

    read: Effect.fn(function* ({ olds, output, previous }) {
      const clusterId =
        output?.clusterId ?? (olds !== undefined ? clusterIdOf(olds.cluster) : undefined);
      if (clusterId === undefined) return undefined;
      const database = olds?.database ?? output?.database ?? DEFAULT_POSTGRES_DATABASE;
      const name = olds?.name ?? output?.name;
      if (name === undefined || name.length === 0) return undefined;
      const found = yield* getExtension(clusterId, database, name);
      if (found?.system === true) {
        return yield* new PostgresSystemExtensionError({
          clusterId,
          database,
          extensionName: name,
        });
      }
      if (found?.installed === undefined || found.installed === null) return undefined;
      const attrs = toAttrs(clusterId, database, found);
      if (output !== undefined) return attrs;
      if (
        previous?.clusterId === clusterId &&
        previous.database === database &&
        previous.name === name
      ) {
        return attrs;
      }
      return Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      // Extensions carry no Alchemy ownership marker; destroying the parent cluster removes them.
      return [] as PostgresExtension["Attributes"][];
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as PostgresExtensionProps);
      const clusterId = clusterIdOf(props.cluster) ?? output?.clusterId;
      if (clusterId === undefined) {
        return yield* Effect.die("PostgresExtension requires a resolved Fly.Postgres cluster");
      }
      const database = props.database ?? DEFAULT_POSTGRES_DATABASE;
      const name = props.name;

      let observed = yield* getExtension(clusterId, database, name);
      if (observed?.system === true) {
        return yield* new PostgresSystemExtensionError({
          clusterId,
          database,
          extensionName: name,
        });
      }
      const alreadyInstalled = observed?.installed !== undefined && observed.installed !== null;
      if (
        (output === undefined ||
          output.clusterId !== clusterId ||
          output.database !== database ||
          output.name !== name) &&
        alreadyInstalled
      ) {
        return yield* new OwnedBySomeoneElse({
          resourceType: "Fly.PostgresExtension",
          logicalId: id,
          physicalName: `${clusterId}/${database}/${name}`,
          message: `Fly Postgres extension '${name}' is already enabled in database '${database}' on cluster '${clusterId}'. Re-run with --adopt to take it over.`,
        });
      }

      if (!alreadyInstalled) {
        yield* machines.enablePostgresExtension({
          postgres_cluster_id: clusterId,
          database_name: database,
          name,
          ...(props.schema !== undefined ? { schema: props.schema } : {}),
          ...(props.createSchema !== undefined ? { create_schema: props.createSchema } : {}),
        });
        observed = yield* getExtension(clusterId, database, name);
      }

      if (observed !== undefined) {
        return toAttrs(clusterId, database, observed);
      }
      return {
        clusterId,
        database,
        name,
        version: undefined,
        schema: props.schema,
        system: false,
      };
    }),

    delete: Effect.fn(function* ({ olds, output }) {
      if (output.clusterId.length === 0 || output.name.length === 0) return;
      if (output.system) {
        return yield* new PostgresSystemExtensionError({
          clusterId: output.clusterId,
          database: output.database,
          extensionName: output.name,
        });
      }
      yield* machines
        .disablePostgresExtension({
          postgres_cluster_id: output.clusterId,
          database_name: output.database,
          extension_name: output.name,
          ...(olds?.forceDisable ? { force: true } : {}),
        })
        .pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void));
    }),
  });
