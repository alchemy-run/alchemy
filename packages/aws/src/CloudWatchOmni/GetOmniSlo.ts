import type * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Slo } from "./Slo.ts";

export interface GetOmniSloRequest extends Omit<omni.GetOmniSloInput, "spaceId" | "sloId"> {}

/**
 * Runtime binding for `cloudwatch:GetOmniSlo` — read the bound {@link Slo}:
 * its definition and its state as of the last state change. The SLO's space
 * and ID are injected automatically.
 *
 * Provide the implementation with
 * `Effect.provide(AWS.CloudWatchOmni.GetOmniSloHttp)`.
 *
 * ### Reading SLOs
 * **Example:** Read an SLO's definition and state
 * ```typescript
 * // init — bind the operation to the SLO
 * const getSlo = yield* AWS.CloudWatchOmni.GetOmniSlo(availability);
 *
 * // runtime
 * const { slo } = yield* getSlo();
 * yield* Effect.log(slo.state?.value);
 * ```
 *
 * @binding
 */
export interface GetOmniSlo extends Binding.Service<
  GetOmniSlo,
  "AWS.CloudWatchOmni.GetOmniSlo",
  (
    slo: Slo,
  ) => Effect.Effect<
    (request?: GetOmniSloRequest) => Effect.Effect<omni.GetOmniSloOutput, omni.GetOmniSloError>
  >
> {}

export const GetOmniSlo = Binding.Service<GetOmniSlo>("AWS.CloudWatchOmni.GetOmniSlo");
