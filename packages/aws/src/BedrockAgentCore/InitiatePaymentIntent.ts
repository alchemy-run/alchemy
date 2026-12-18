import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface InitiatePaymentIntentRequest extends Omit<
  agentcore.InitiatePaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Starts an approved payment intent with its payment provider.
 *
 * It creates the provider-side payment session (a Stripe PaymentIntent, a
 * PayPal order, an Amazon Pay checkout session) and returns the provider's
 * reference and data for the checkout UI. It fails until the buyer has
 * approved the intent's current version.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.InitiatePaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Initiating Payments
 * **Example:** Start the Provider's Payment Session
 * ```typescript
 * // init
 * const initiatePaymentIntent = yield* AgentCore.InitiatePaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const session = yield* initiatePaymentIntent({
 *       userId: "user-1",
 *       paymentIntentId,
 *     });
 *     return HttpServerResponse.json({
 *       partnerIntentReference: session.partnerIntentReference,
 *       partnerIntentData: session.partnerIntentData,
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface InitiatePaymentIntent extends Binding.Service<
  InitiatePaymentIntent,
  "AWS.BedrockAgentCore.InitiatePaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: InitiatePaymentIntentRequest,
    ) => Effect.Effect<
      agentcore.InitiatePaymentIntentResponse,
      agentcore.InitiatePaymentIntentError
    >
  >
> {}
export const InitiatePaymentIntent = Binding.Service<InitiatePaymentIntent>(
  "AWS.BedrockAgentCore.InitiatePaymentIntent",
);
