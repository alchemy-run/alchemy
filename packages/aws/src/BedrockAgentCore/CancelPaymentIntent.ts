import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface CancelPaymentIntentRequest extends Omit<
  agentcore.CancelPaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Cancels a payment intent that has not been captured. An intent that
 * was never authorized is abandoned, and an authorized one has its held funds
 * released. A captured, failed or already cancelled intent can't be
 * cancelled.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.CancelPaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Cancelling Payments
 * **Example:** Cancel an Abandoned Checkout
 * ```typescript
 * // init
 * const cancelPaymentIntent = yield* AgentCore.CancelPaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent } = yield* cancelPaymentIntent({
 *       userId: "user-1",
 *       paymentIntentId,
 *     });
 *     return HttpServerResponse.json({ status: paymentIntent.status }); // CANCELLED
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface CancelPaymentIntent extends Binding.Service<
  CancelPaymentIntent,
  "AWS.BedrockAgentCore.CancelPaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: CancelPaymentIntentRequest,
    ) => Effect.Effect<agentcore.CancelPaymentIntentResponse, agentcore.CancelPaymentIntentError>
  >
> {}
export const CancelPaymentIntent = Binding.Service<CancelPaymentIntent>(
  "AWS.BedrockAgentCore.CancelPaymentIntent",
);
