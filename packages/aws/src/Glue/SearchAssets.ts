import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

export interface SearchAssetsRequest extends glue.SearchAssetsInput {}

/**
 * Runtime binding for `glue:SearchAssets`.
 *
 * Searches the assets of the AWS Glue Data Catalog by meaning: tables, once
 * catalog discovery is turned on for the account, and the assets you write
 * with `AWS.Glue.Asset`. A request needs `SearchText`, a `FilterClause`, or
 * both. A new or changed asset takes up to a minute to show up.
 *
 * The search covers the whole catalog of the account and region, so the
 * binding takes no resource argument. Provide the implementation with
 * `Effect.provide(AWS.Glue.SearchAssetsHttp)`.
 * ### Searching the Data Catalog
 * **Example:** Find assets by what they are about
 * ```typescript
 * // init
 * const searchAssets = yield* AWS.Glue.SearchAssets();
 *
 * // runtime
 * const { Items } = yield* searchAssets({ SearchText: "overdrawn accounts" });
 * const ids = (Items ?? []).map((asset) => asset.Id);
 * ```
 *
 * **Example:** Only assets of one type
 * ```typescript
 * const { Items } = yield* searchAssets({
 *   SearchText: "ledger",
 *   FilterClause: {
 *     AttributeFilter: {
 *       Attribute: "AssetTypeId",
 *       Comparator: "EQUALS",
 *       Value: { StringValue: "amazon::ReferenceLink" },
 *     },
 *   },
 * });
 * ```
 *
 * @binding
 */
export interface SearchAssets extends Binding.Service<
  SearchAssets,
  "AWS.Glue.SearchAssets",
  () => Effect.Effect<
    (request: SearchAssetsRequest) => Effect.Effect<glue.SearchAssetsOutput, glue.SearchAssetsError>
  >
> {}

export const SearchAssets = Binding.Service<SearchAssets>("AWS.Glue.SearchAssets");
