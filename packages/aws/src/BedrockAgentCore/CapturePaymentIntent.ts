import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface CapturePaymentIntentRequest extends Omit<
  agentcore.CapturePaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Captures funds held by an authorized payment intent. **This moves
 * money.** It applies to intents created with `captureStrategy: "FUTURE"` on
 * Stripe and PayPal; an `INSTANT` intent is already captured when authorized.
 *
 * Omit `captureAmount` to capture the full authorized amount, or pass a
 * smaller one for a partial capture. A capture the provider has accepted but
 * not settled comes back `CAPTURE_PENDING`: it already exists at the
 * provider, so never retry it with a new `clientToken`.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.CapturePaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Capturing Payments
 * **Example:** Capture Part of an Authorized Payment
 * ```typescript
 * // init
 * const capturePaymentIntent = yield* AgentCore.CapturePaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent, capture } = yield* capturePaymentIntent({
 *       userId: "user-1",
 *       paymentIntentId,
 *       captureAmount: { value: "10.00", currency: "USD" },
 *       // the same token on a retry never captures twice
 *       clientToken: orderId,
 *     });
 *     return HttpServerResponse.json({
 *       status: paymentIntent.status, // PARTIALLY_CAPTURED or CAPTURED
 *       captureStatus: capture.status,
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface CapturePaymentIntent extends Binding.Service<
  CapturePaymentIntent,
  "AWS.BedrockAgentCore.CapturePaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: CapturePaymentIntentRequest,
    ) => Effect.Effect<agentcore.CapturePaymentIntentResponse, agentcore.CapturePaymentIntentError>
  >
> {}
export const CapturePaymentIntent = Binding.Service<CapturePaymentIntent>(
  "AWS.BedrockAgentCore.CapturePaymentIntent",
);
