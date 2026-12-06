import type * as SVC from "@distilled.cloud/aws/emr";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for `elasticmapreduce:GetSystemTablesConfiguration` —
 * reads the account's EMR system tables configuration in the current Region:
 * for each EMR platform, which system tables are on, how they are encrypted,
 * and the status of each table. Pass `Platform` to read one platform.
 *
 * System tables are not available to every account. Where they aren't, the
 * call fails with the typed `ValidationException` ("not available for this
 * account"). Provide the implementation with
 * `Effect.provide(AWS.EMR.GetSystemTablesConfigurationHttp)`.
 * ### System Tables
 * **Example:** Read the Serverless System Tables
 * ```typescript
 * const getSystemTablesConfiguration = yield* AWS.EMR.GetSystemTablesConfiguration();
 *
 * const { Configurations } = yield* getSystemTablesConfiguration({
 *   Platform: "EMR_SERVERLESS",
 * });
 * const tables = Configurations[0]?.Tables.map((t) => `${t.TableType}: ${t.Status}`);
 * ```
 *
 * @binding
 */
export interface GetSystemTablesConfiguration extends Binding.Service<
  GetSystemTablesConfiguration,
  "AWS.EMR.GetSystemTablesConfiguration",
  () => Effect.Effect<
    (
      request?: SVC.GetSystemTablesConfigurationInput,
    ) => Effect.Effect<
      SVC.GetSystemTablesConfigurationOutput,
      SVC.GetSystemTablesConfigurationError
    >
  >
> {}
export const GetSystemTablesConfiguration = Binding.Service<GetSystemTablesConfiguration>(
  "AWS.EMR.GetSystemTablesConfiguration",
);
