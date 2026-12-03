import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Lookup } from "./Lookup.ts";

export interface GetLookupRequest extends Omit<omni.GetLookupRequest, "identifier"> {}

/**
 * Runtime binding for `cloudwatch:GetLookup` — read the metadata of the bound
 * {@link Lookup}: its columns, row count, size and encryption key. The table's
 * ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.GetLookupHttp)`.
 *
 * ### Reading Lookup Tables
 * **Example:** Read a lookup table's metadata
 * ```typescript
 * // init — bind the operation to the lookup table
 * const getLookup = yield* AWS.CloudWatchOmni.GetLookup(owners);
 *
 * // runtime
 * const { columns, rowCount } = yield* getLookup();
 * ```
 *
 * @binding
 */
export interface GetLookup extends Binding.Service<
  GetLookup,
  "AWS.CloudWatchOmni.GetLookup",
  (
    lookup: Lookup,
  ) => Effect.Effect<
    (request?: GetLookupRequest) => Effect.Effect<omni.GetLookupResponse, omni.GetLookupError>
  >
> {}

export const GetLookup = Binding.Service<GetLookup>("AWS.CloudWatchOmni.GetLookup");
