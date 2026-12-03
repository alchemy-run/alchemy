import type * as lf from "@distilled.cloud/aws/lakeformation";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Request for {@link AnalyzeAccess}.
 */
export interface AnalyzeAccessRequest extends lf.AnalyzeAccessRequest {}

/**
 * Runtime binding for `lakeformation:AnalyzeAccess`.
 *
 * Returns the effective access of a principal on a Data Catalog resource:
 * the actions it is authorized to perform, the columns and rows a `SELECT`
 * reaches, and the Lake Formation grants and row-level security policies
 * that contributed. The function's role must be a data lake administrator
 * or a read-only administrator (see `AWS.LakeFormation.DataLakeSettings`),
 * or hold `SUPER` with the grant option on the resource. The binding also
 * grants the Glue metadata reads (`glue:GetDatabase`, `glue:GetTable`) that
 * Lake Formation makes as the caller to resolve the database or table.
 * Provide the implementation with
 * `Effect.provide(AWS.LakeFormation.AnalyzeAccessHttp)`.
 *
 * ### Auditing Permissions
 * **Example:** Explain a Principal's Access to a Table
 * ```typescript
 * // init: an account-level binding takes no resource
 * const analyzeAccess = yield* AWS.LakeFormation.AnalyzeAccess();
 *
 * // runtime
 * const { AccessDecision } = yield* analyzeAccess({
 *   Principal: { DataLakePrincipalIdentifier: analystRoleArn },
 *   Resource: { Table: { DatabaseName: "sales", Name: "orders" } },
 * });
 * const canSelect = AccessDecision?.AuthorizedActions?.includes("SELECT");
 * const grants = AccessDecision?.ContributingGrants ?? [];
 * ```
 *
 * @binding
 */
export interface AnalyzeAccess extends Binding.Service<
  AnalyzeAccess,
  "AWS.LakeFormation.AnalyzeAccess",
  () => Effect.Effect<
    (
      request: AnalyzeAccessRequest,
    ) => Effect.Effect<lf.AnalyzeAccessResponse, lf.AnalyzeAccessError>
  >
> {}

export const AnalyzeAccess = Binding.Service<AnalyzeAccess>("AWS.LakeFormation.AnalyzeAccess");
