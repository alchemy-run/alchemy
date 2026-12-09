import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface GetPaymentIntentRequest extends Omit<
  agentcore.GetPaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Reads a payment intent: its status, the buyer's approval status, the
 * authorized and captured amounts, and its captures.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.GetPaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Reading Payment Intents
 * **Example:** Check Whether the Buyer Approved
 * ```typescript
 * // init
 * const getPaymentIntent = yield* AgentCore.GetPaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent } = yield* getPaymentIntent({
 *       userId: "user-1",
 *       paymentIntentId,
 *     });
 *     return HttpServerResponse.json({
 *       status: paymentIntent.status,
 *       approved: paymentIntent.buyerApprovalStatus === "BUYER_APPROVAL_CONFIRMED",
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface GetPaymentIntent extends Binding.Service<
  GetPaymentIntent,
  "AWS.BedrockAgentCore.GetPaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: GetPaymentIntentRequest,
    ) => Effect.Effect<agentcore.GetPaymentIntentResponse, agentcore.GetPaymentIntentError>
  >
> {}
export const GetPaymentIntent = Binding.Service<GetPaymentIntent>(
  "AWS.BedrockAgentCore.GetPaymentIntent",
);
