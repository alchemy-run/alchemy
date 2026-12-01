import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface AuthorizePaymentIntentRequest extends Omit<
  agentcore.AuthorizePaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Authorizes a payment intent with its payment provider. **This moves
 * money**: an intent with `captureStrategy: "INSTANT"` is captured, and one
 * with `"FUTURE"` has its funds held until `AgentCore.CapturePaymentIntent`.
 *
 * Stripe and PayPal need no `partnerCallbackResult`. Amazon Pay requires the
 * `amazonCheckoutSessionId` the buyer's checkout returned.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.AuthorizePaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Authorizing Payments
 * **Example:** Authorize an Initiated Payment
 * ```typescript
 * // init
 * const authorizePaymentIntent = yield* AgentCore.AuthorizePaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent } = yield* authorizePaymentIntent({
 *       userId: "user-1",
 *       paymentIntentId,
 *     });
 *     return HttpServerResponse.json({
 *       status: paymentIntent.status, // AUTHORIZED or CAPTURED
 *       authorizedAmount: paymentIntent.authorizedAmount,
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface AuthorizePaymentIntent extends Binding.Service<
  AuthorizePaymentIntent,
  "AWS.BedrockAgentCore.AuthorizePaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: AuthorizePaymentIntentRequest,
    ) => Effect.Effect<
      agentcore.AuthorizePaymentIntentResponse,
      agentcore.AuthorizePaymentIntentError
    >
  >
> {}
export const AuthorizePaymentIntent = Binding.Service<AuthorizePaymentIntent>(
  "AWS.BedrockAgentCore.AuthorizePaymentIntent",
);
