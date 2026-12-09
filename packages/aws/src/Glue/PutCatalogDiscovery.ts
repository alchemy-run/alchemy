import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Runtime binding for the Glue `PutCatalogDiscovery` operation (IAM action
 * `aws-catalog:PutCatalogDiscovery`: catalog discovery is authorized under the
 * `aws-catalog` prefix, not `glue`).
 *
 * Turns business context and search on (`OPTED_IN`) or off (`OPTED_OUT`)
 * for the account's Glue Data Catalog. Putting the mode that is already set
 * does nothing, unless the last change failed, in which case Glue runs it
 * again. While an earlier change is still running the call fails with the
 * typed `ConflictException`. Problems with the change come back in `Errors`.
 *
 * This changes an account setting from a running function. To keep the mode
 * as part of a stack instead, use {@link CatalogDiscovery}. Provide the
 * implementation with `Effect.provide(AWS.Glue.PutCatalogDiscoveryHttp)`.
 *
 * ### Catalog Discovery
 * **Example:** Turn Search On From a Function
 * ```typescript
 * // init: an account-level binding takes no resource
 * const putCatalogDiscovery = yield* AWS.Glue.PutCatalogDiscovery();
 *
 * // runtime
 * const { Mode, Errors } = yield* putCatalogDiscovery({ Mode: "OPTED_IN" }).pipe(
 *   Effect.retry({
 *     while: (e) => e._tag === "ConflictException",
 *     schedule: Schedule.spaced("5 seconds"),
 *     times: 6,
 *   }),
 * );
 * ```
 *
 * @binding
 */
export interface PutCatalogDiscovery extends Binding.Service<
  PutCatalogDiscovery,
  "AWS.Glue.PutCatalogDiscovery",
  () => Effect.Effect<
    (
      request: glue.PutCatalogDiscoveryInput,
    ) => Effect.Effect<glue.PutCatalogDiscoveryOutput, glue.PutCatalogDiscoveryError>
  >
> {}

export const PutCatalogDiscovery = Binding.Service<PutCatalogDiscovery>(
  "AWS.Glue.PutCatalogDiscovery",
);
