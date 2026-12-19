import * as glue from "@distilled.cloud/aws/glue";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";

/** The name AWS reserves for the catalog of an account's table buckets. */
const CATALOG_NAME = "s3tablescatalog";

/** The principal that stands for "whoever IAM allows". */
const IAM_ALLOWED_PRINCIPALS = "IAM_ALLOWED_PRINCIPALS";

export interface CatalogIntegrationProps {}

export interface CatalogIntegration extends Resource<
  "AWS.S3Tables.CatalogIntegration",
  CatalogIntegrationProps,
  {
    /** The catalog's name in the Glue Data Catalog: always `s3tablescatalog`. */
    catalogName: string;
    /** The id Glue gave the catalog. */
    catalogId: string;
    /** The catalog's ARN. */
    catalogArn: string;
    /**
     * What decides who may read a table through the catalog: `iam` when IAM
     * policies alone do, `lake-formation` when Lake Formation grants do too.
     */
    accessControl: "iam" | "lake-formation";
  },
  {},
  Providers
> {}

/**
 * The integration of S3 Tables with the AWS analytics services, for one
 * account and region: every table bucket in the region appears in the Glue
 * Data Catalog under `s3tablescatalog`, so Athena, Redshift, EMR and Glue
 * jobs can query its tables by name.
 *
 * There is one integration per account and region, whatever declares it. A
 * stack that finds it already on uses it as it is, and destroying a stack
 * leaves it on, since other stacks' queries may read through it. The S3
 * console turns it on when it creates a table bucket; the API does not.
 *
 * A new integration is governed by IAM alone: a principal reads a table
 * when its policies allow the table in S3 Tables, the catalog in Glue, and
 * the engine it queries with. An integration that was already made with
 * Lake Formation is left as it is, and reports `accessControl:
 * "lake-formation"`.
 *
 * Table, namespace and column names must be lowercase to be seen through
 * the catalog.
 *
 * ### Turning the integration on
 * **Example:** Query a table bucket from Athena
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const catalog = yield* AWS.S3Tables.CatalogIntegration("Catalog");
 * const bucket = yield* AWS.S3Tables.TableBucket("Lake");
 * // SELECT * FROM "s3tablescatalog/<bucket name>"."<namespace>"."<table>"
 * ```
 *
 * ### Turning the integration off
 * **Example:** Remove the catalog when the stack is destroyed
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const catalog = yield* AWS.S3Tables.CatalogIntegration("Catalog").pipe(
 *   RemovalPolicy.destroy(),
 * );
 * ```
 *
 * @resource
 */
export const CatalogIntegration = Resource<CatalogIntegration>("AWS.S3Tables.CatalogIntegration", {
  defaultRemovalPolicy: "retain",
});

/** The catalog was just created and could not be read back. */
class CatalogIntegrationMissing extends Data.TaggedError("AWS.S3Tables.CatalogIntegrationMissing")<{
  readonly message: string;
}> {}

export const CatalogIntegrationProvider = () =>
  Provider.effect(
    CatalogIntegration,
    Effect.gen(function* () {
      const observe = Effect.gen(function* () {
        const { accountId, region, partition } = yield* AWSEnvironment.current;
        const catalog = yield* glue.getCatalog({ CatalogId: CATALOG_NAME }).pipe(
          Effect.map((response) => response.Catalog),
          Effect.catchTag("EntityNotFoundException", () => Effect.undefined),
        );
        if (catalog === undefined) return undefined;
        const defaults = [
          ...(catalog.CreateDatabaseDefaultPermissions ?? []),
          ...(catalog.CreateTableDefaultPermissions ?? []),
        ];
        return {
          catalogName: catalog.Name,
          catalogId: catalog.CatalogId ?? `${accountId}:${CATALOG_NAME}`,
          catalogArn:
            catalog.ResourceArn ??
            `arn:${partition}:glue:${region}:${accountId}:catalog/${CATALOG_NAME}`,
          accessControl: defaults.some(
            (granted) => granted.Principal?.DataLakePrincipalIdentifier === IAM_ALLOWED_PRINCIPALS,
          )
            ? ("iam" as const)
            : ("lake-formation" as const),
        };
      });

      return CatalogIntegration.Provider.of({
        stables: ["catalogName", "catalogId", "catalogArn"],

        list: () => Effect.map(observe, (found) => (found === undefined ? [] : [found])),

        // The integration is the account's, not a stack's: whoever declares
        // it shares the one there is.
        read: () => observe,

        reconcile: Effect.fn(function* ({ session }) {
          // 1. OBSERVE
          let found = yield* observe;

          // 2. ENSURE
          if (found === undefined) {
            const { accountId, region, partition } = yield* AWSEnvironment.current;
            const everyone = [
              {
                Principal: { DataLakePrincipalIdentifier: IAM_ALLOWED_PRINCIPALS },
                Permissions: ["ALL"],
              },
            ];
            yield* glue
              .createCatalog({
                Name: CATALOG_NAME,
                CatalogInput: {
                  FederatedCatalog: {
                    Identifier: `arn:${partition}:s3tables:${region}:${accountId}:bucket/*`,
                    ConnectionName: "aws:s3tables",
                  },
                  CreateDatabaseDefaultPermissions: everyone,
                  CreateTableDefaultPermissions: everyone,
                  AllowFullTableExternalDataAccess: "True",
                },
              })
              .pipe(
                // Another stack turned it on first.
                Effect.catchTag(
                  ["AlreadyExistsException", "FederatedResourceAlreadyExistsException"],
                  () => Effect.void,
                ),
              );
            found = yield* observe;
          }
          if (found === undefined) {
            return yield* new CatalogIntegrationMissing({
              message: `${CATALOG_NAME} could not be read back from Glue.`,
            });
          }

          yield* session.note(found.catalogArn);
          return found;
        }),

        delete: Effect.fn(function* () {
          yield* glue
            .deleteCatalog({ CatalogId: CATALOG_NAME })
            .pipe(Effect.catchTag("EntityNotFoundException", () => Effect.void));
        }),
      });
    }),
  );
