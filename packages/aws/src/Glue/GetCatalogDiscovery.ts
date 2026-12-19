import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the Glue `GetCatalogDiscovery` operation (IAM action
 * `aws-catalog:GetCatalogDiscovery`: catalog discovery is authorized under the
 * `aws-catalog` prefix, not `glue`).
 *
 * Reads the catalog discovery mode of the account's Glue Data Catalog
 * (whether business context and search is on) and any problems with the last
 * change to it, including the work Glue runs in the background after a
 * change. To manage the mode as part of a stack, use
 * {@link CatalogDiscovery}. Provide the implementation with
 * `Effect.provide(AWS.Glue.GetCatalogDiscoveryHttp)`.
 *
 * ### Catalog Discovery
 * **Example:** Check Whether Search Is On
 * ```typescript
 * // init: an account-level binding takes no resource
 * const getCatalogDiscovery = yield* AWS.Glue.GetCatalogDiscovery();
 *
 * // runtime
 * const { Mode, Errors } = yield* getCatalogDiscovery();
 * const searchable = Mode === "OPTED_IN" && (Errors ?? []).length === 0;
 * ```
 *
 * @binding
 */
export interface GetCatalogDiscovery extends Binding.Service<
  GetCatalogDiscovery,
  "AWS.Glue.GetCatalogDiscovery",
  () => Effect.Effect<
    (
      request?: glue.GetCatalogDiscoveryInput,
    ) => Effect.Effect<glue.GetCatalogDiscoveryOutput, glue.GetCatalogDiscoveryError>
  >
> {}

export const GetCatalogDiscovery = Binding.Service<GetCatalogDiscovery>(
  "AWS.Glue.GetCatalogDiscovery",
);
