import * as glue from "@distilled.cloud/aws/glue";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import {
  cleanMap,
  databaseArn,
  deleteGlueDatabase,
  retryWhileConcurrentModification,
} from "./internal.ts";

export interface DatabaseProps {
  /**
   * Name of the database. Glue lowercases database names, so provide a
   * lowercase name. If omitted, a unique lowercase name is generated.
   * Changing the name replaces the database.
   * @default a generated lowercase physical name
   */
  databaseName?: string;
  /**
   * A description of the database.
   */
  description?: string;
  /**
   * The location of the database (for example, an S3 path) used as the
   * default for tables that do not specify their own location.
   */
  locationUri?: string;
  /**
   * Free-form key/value properties stored on the database. Alchemy adds its
   * own `alchemy::*` ownership markers to this map (Glue databases are not
   * ARN-taggable) — user keys are preserved alongside them.
   */
  parameters?: Record<string, string>;
  /**
   * The AWS account ID of the Data Catalog the database lives in. Changing it
   * replaces the database.
   * @default the caller's account (the default Data Catalog)
   */
  catalogId?: string;
  /**
   * Make the database a resource link: a name in this catalog for a
   * database that lives in another, such as a namespace of an S3 table
   * bucket under `s3tablescatalog`. Queries and views name the link as they
   * would any database. Changing it replaces the database.
   *
   * A link holds no `parameters`, so nothing marks it as this stack's: one
   * that already exists under the same name is never taken over unless the
   * deploy runs with `--adopt`.
   */
  targetDatabase?: {
    /**
     * The catalog the database lives in, such as
     * `<account>:s3tablescatalog/<table bucket>`.
     */
    catalogId: string;
    /** The database's name in that catalog. */
    databaseName: string;
    /**
     * The region the database lives in.
     * @default the link's own region
     */
    region?: string;
  };
}

export interface Database extends Resource<
  "AWS.Glue.Database",
  DatabaseProps,
  {
    /** The (lowercase) name of the database. */
    databaseName: string;
    /** The ARN of the database. */
    databaseArn: string;
    /** The AWS account ID of the Data Catalog the database lives in. */
    catalogId: string;
    /**
     * Description, location and parameters (including the ownership
     * markers), as observed. Lets `alchemy drift` detect out-of-band
     * changes.
     */
    configuration?: {
      description?: string;
      locationUri?: string;
      parameters: Record<string, string>;
      targetDatabase?: { catalogId: string; databaseName: string; region?: string };
    };
  },
  {},
  Providers,
  DatabaseLookup
> {}

/**
 * Props for {@link Database.lookup}: find a database this stack doesn't
 * manage, in the ambient account's Data Catalog.
 */
export interface DatabaseLookup {
  /** The name of the existing database. */
  databaseName: string;
}

/**
 * An AWS Glue Data Catalog database — the top-level container for Glue tables
 * that Athena, EMR, Redshift Spectrum, and Glue jobs query. Databases are free
 * and instant to create.
 * ### Creating Databases
 * **Example:** Basic Database
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const database = yield* AWS.Glue.Database("Analytics", {
 *   databaseName: "analytics",
 * });
 * ```
 *
 * **Example:** Database with a Default S3 Location
 * ```typescript
 * const database = yield* AWS.Glue.Database("Analytics", {
 *   databaseName: "analytics",
 *   description: "Curated analytics tables",
 *   locationUri: "s3://my-data-lake/analytics/",
 *   parameters: { classification: "parquet" },
 * });
 * ```
 *
 * ### Linking to a database in another catalog
 * **Example:** Name an S3 table bucket's namespace in the default catalog
 * ```typescript
 * const { accountId } = yield* AWS.AWSEnvironment.current;
 * yield* AWS.S3Tables.CatalogIntegration("Catalog");
 *
 * // SELECT * FROM "bank"."accounts", and views over it
 * const bank = yield* AWS.Glue.Database("Bank", {
 *   databaseName: "bank",
 *   targetDatabase: {
 *     catalogId: Output.interpolate`${accountId}:s3tablescatalog/${bucket.name}`,
 *     databaseName: namespace.namespace,
 *   },
 * });
 * ```
 *
 * ### Looking up an existing database
 * `Database.lookup` references a database Alchemy doesn't manage (created in the
 * console or by another stack), found by `databaseName`. It is read during
 * plan/deploy and never created, updated or deleted.
 *
 * **Example:** Add a table to an existing database
 * ```typescript
 * const lake = AWS.Glue.Database.lookup({ databaseName: "lake" });
 *
 * yield* AWS.Glue.Table("Events", {
 *   databaseName: lake.databaseName,
 * });
 * ```
 *
 * @resource
 */
export const Database = Resource<Database>("AWS.Glue.Database");

/**
 * The settings `read` and `reconcile` both report, so a converged database
 * reads unchanged.
 */
const observeDatabaseConfiguration = (db: glue.Database) => ({
  description: db.Description || undefined,
  locationUri: db.LocationUri || undefined,
  parameters: cleanMap(db.Parameters),
  ...(db.TargetDatabase?.CatalogId !== undefined && db.TargetDatabase.DatabaseName !== undefined
    ? {
        targetDatabase: {
          catalogId: db.TargetDatabase.CatalogId,
          databaseName: db.TargetDatabase.DatabaseName,
          ...(db.TargetDatabase.Region ? { region: db.TargetDatabase.Region } : {}),
        },
      }
    : {}),
});

export const DatabaseProvider = () =>
  Provider.effect(
    Database,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: { databaseName?: string | undefined },
      ) {
        return (
          props.databaseName ?? (yield* createPhysicalName({ id, maxLength: 255, lowercase: true }))
        );
      });

      const observe = Effect.fn(function* (name: string, catalogId: string | undefined) {
        return yield* glue.getDatabase({ Name: name, CatalogId: catalogId }).pipe(
          Effect.map((r) => r.Database),
          Effect.catchTag("EntityNotFoundException", () => Effect.undefined),
        );
      });

      return Database.Provider.of({
        stables: ["databaseName", "databaseArn", "catalogId"],

        list: () =>
          Effect.gen(function* () {
            const { accountId, region } = yield* AWSEnvironment.current;
            const pages = yield* glue.getDatabases.pages({}).pipe(Stream.runCollect);
            return Array.from(pages)
              .flatMap((page) => page.DatabaseList ?? [])
              .map((db) => ({
                databaseName: db.Name,
                databaseArn: databaseArn(region, db.CatalogId ?? accountId, db.Name),
                catalogId: db.CatalogId ?? accountId,
              }));
          }),

        lookup: Effect.fn(function* ({ databaseName }) {
          const { accountId, region } = yield* AWSEnvironment.current;
          const db = yield* observe(databaseName, accountId);
          if (db === undefined) return undefined;
          return {
            databaseName: db.Name,
            databaseArn: databaseArn(region, db.CatalogId ?? accountId, db.Name),
            catalogId: db.CatalogId ?? accountId,
            configuration: observeDatabaseConfiguration(db),
          };
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const { accountId, region } = yield* AWSEnvironment.current;
          const catalogId = output?.catalogId ?? olds?.catalogId ?? accountId;
          const name = output?.databaseName ?? (yield* createName(id, olds ?? {}));
          const db = yield* observe(name, catalogId);
          if (db === undefined) return undefined;
          const attrs = {
            databaseName: db.Name,
            databaseArn: databaseArn(region, db.CatalogId ?? catalogId, db.Name),
            catalogId: db.CatalogId ?? catalogId,
            configuration: observeDatabaseConfiguration(db),
          };
          // Glue databases are not ARN-taggable — ownership markers live in
          // the database Parameters map.
          // A resource link holds no parameters, so nothing marks it as ours:
          // one this stack has no record of is not.
          if (db.TargetDatabase !== undefined) return output === undefined ? Unowned(attrs) : attrs;
          return (yield* hasAlchemyTags(id, cleanMap(db.Parameters))) ? attrs : Unowned(attrs);
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createName(id, olds);
          const newName = yield* createName(id, news);
          if (oldName !== newName) return { action: "replace" } as const;
          if ((olds.catalogId ?? undefined) !== (news.catalogId ?? undefined)) {
            return { action: "replace" } as const;
          }
          if (
            JSON.stringify(olds.targetDatabase ?? null) !==
            JSON.stringify(news.targetDatabase ?? null)
          ) {
            return { action: "replace" } as const;
          }
          // description / locationUri / parameters → update
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const { accountId, region } = yield* AWSEnvironment.current;
          const catalogId = news.catalogId ?? output?.catalogId ?? accountId;
          const name = output?.databaseName ?? (yield* createName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredParameters = { ...news.parameters, ...internalTags };

          const databaseInput = {
            Name: name,
            Description: news.description,
            LocationUri: news.locationUri,
            // Glue refuses parameters on a resource link.
            Parameters: news.targetDatabase === undefined ? desiredParameters : undefined,
            TargetDatabase:
              news.targetDatabase === undefined
                ? undefined
                : {
                    CatalogId: news.targetDatabase.catalogId,
                    DatabaseName: news.targetDatabase.databaseName,
                    Region: news.targetDatabase.region,
                  },
          };

          // 1. OBSERVE
          let db = yield* observe(name, catalogId);

          // 2. ENSURE
          if (db === undefined) {
            yield* glue
              .createDatabase({
                CatalogId: catalogId,
                DatabaseInput: databaseInput,
              })
              .pipe(
                Effect.catchTag("AlreadyExistsException", () => Effect.void),
                retryWhileConcurrentModification,
              );
            db = yield* observe(name, catalogId);
          } else {
            // 3. SYNC — UpdateDatabase replaces the full DatabaseInput.
            yield* glue
              .updateDatabase({
                CatalogId: catalogId,
                Name: name,
                DatabaseInput: databaseInput,
              })
              .pipe(retryWhileConcurrentModification);
            db = yield* observe(name, catalogId);
          }

          yield* session.note(name);
          return {
            databaseName: name,
            databaseArn: databaseArn(region, db?.CatalogId ?? catalogId, name),
            catalogId: db?.CatalogId ?? catalogId,
            configuration: db && observeDatabaseConfiguration(db),
          };
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* deleteGlueDatabase(output.databaseName, output.catalogId);
        }),
      });
    }),
  );
