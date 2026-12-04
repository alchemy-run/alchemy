import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Space } from "./Space.ts";

export interface ListOmniSlosRequest extends Omit<omni.ListOmniSlosInput, "spaceId"> {}

/**
 * Runtime binding for `cloudwatch:ListOmniSlos` — list the SLOs in the bound
 * {@link Space} with their current state, optionally filtered and sorted. The
 * space's ID is injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.ListOmniSlosHttp)`.
 *
 * ### Listing SLOs
 * **Example:** List the SLOs that are breaching
 * ```typescript
 * // init — bind the operation to the space
 * const listSlos = yield* AWS.CloudWatchOmni.ListOmniSlos(space);
 *
 * // runtime
 * const { items } = yield* listSlos({ filterCriteria: { stateValue: ["CRITICAL"] } });
 * ```
 *
 * @binding
 */
export interface ListOmniSlos extends Binding.Service<
  ListOmniSlos,
  "AWS.CloudWatchOmni.ListOmniSlos",
  (
    space: Space,
  ) => Effect.Effect<
    (
      request?: ListOmniSlosRequest,
    ) => Effect.Effect<omni.ListOmniSlosOutput, omni.ListOmniSlosError>
  >
> {}

export const ListOmniSlos = Binding.Service<ListOmniSlos>("AWS.CloudWatchOmni.ListOmniSlos");
