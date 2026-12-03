import type * as SVC from "@distilled.cloud/aws/emr";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for `elasticmapreduce:PutSystemTablesConfiguration` —
 * turns EMR system tables on (`ALL`) or off (`NONE`) for one or more EMR
 * platforms in the account's current Region. System tables keep EMR's
 * operational data as Apache Iceberg tables in Amazon S3 Tables.
 *
 * Each platform in the request has its configuration replaced; platforms
 * left out are unchanged. The call isn't atomic across platforms, so after a
 * failure read the configuration before retrying. An enabled table reports
 * `PROVISIONING` until it is ready. While the storage is still changing after
 * a recent deletion the call fails with the typed `ConflictException`.
 *
 * System tables are not available to every account. Where they aren't, the
 * call fails with the typed `ValidationException` ("not available for this
 * account"). Provide the implementation with
 * `Effect.provide(AWS.EMR.PutSystemTablesConfigurationHttp)`.
 * ### System Tables
 * **Example:** Turn on Every System Table for EMR on EC2
 * ```typescript
 * const putSystemTablesConfiguration = yield* AWS.EMR.PutSystemTablesConfiguration();
 *
 * yield* putSystemTablesConfiguration({
 *   Platforms: [{ Platform: "EMR_EC2", SystemTables: { Mode: "ALL" } }],
 * });
 * ```
 *
 * @binding
 */
export interface PutSystemTablesConfiguration extends Binding.Service<
  PutSystemTablesConfiguration,
  "AWS.EMR.PutSystemTablesConfiguration",
  () => Effect.Effect<
    (
      request: SVC.PutSystemTablesConfigurationInput,
    ) => Effect.Effect<
      SVC.PutSystemTablesConfigurationOutput,
      SVC.PutSystemTablesConfigurationError
    >
  >
> {}
export const PutSystemTablesConfiguration = Binding.Service<PutSystemTablesConfiguration>(
  "AWS.EMR.PutSystemTablesConfiguration",
);
