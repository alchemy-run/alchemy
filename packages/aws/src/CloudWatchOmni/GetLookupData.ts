import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Lookup } from "./Lookup.ts";

export interface GetLookupDataRequest extends Omit<omni.GetLookupDataRequest, "identifier"> {}

/**
 * Runtime binding for `cloudwatch:GetLookupData` — read the content of the
 * bound {@link Lookup} as CSV. The table's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.GetLookupDataHttp)`.
 *
 * ### Reading Lookup Tables
 * **Example:** Read a lookup table's rows
 * ```typescript
 * // init — bind the operation to the lookup table
 * const getLookupData = yield* AWS.CloudWatchOmni.GetLookupData(owners);
 *
 * // runtime — `rows` is the table's CSV, header row first
 * const { rows } = yield* getLookupData();
 * ```
 *
 * @binding
 */
export interface GetLookupData extends Binding.Service<
  GetLookupData,
  "AWS.CloudWatchOmni.GetLookupData",
  (
    lookup: Lookup,
  ) => Effect.Effect<
    (
      request?: GetLookupDataRequest,
    ) => Effect.Effect<omni.GetLookupDataResponse, omni.GetLookupDataError>
  >
> {}

export const GetLookupData = Binding.Service<GetLookupData>("AWS.CloudWatchOmni.GetLookupData");
