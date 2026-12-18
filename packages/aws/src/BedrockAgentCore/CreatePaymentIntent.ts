import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface CreatePaymentIntentRequest extends Omit<
  agentcore.CreatePaymentIntentRequest,
  "paymentManagerArn"
> {}

/**
 * Opens a payment intent: the record of what a buyer is paying for, to
 * which merchant, and through which payment connector.
 *
 * Creating an intent moves no money. The buyer approves it first (see
 * `AgentCore.CreateBuyerApprovalUrl`), and only then can it be initiated,
 * authorized and captured. `captureStrategy` decides what authorizing does:
 * `INSTANT` captures the funds, `FUTURE` holds them for a later capture.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.CreatePaymentIntentHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Opening Payment Intents
 * **Example:** Open a Payment Intent for a Checkout
 * ```typescript
 * // init
 * const createPaymentIntent = yield* AgentCore.CreatePaymentIntent(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { paymentIntent } = yield* createPaymentIntent({
 *       userId: "user-1",
 *       paymentConnectorId,
 *       captureStrategy: "FUTURE",
 *       checkoutDetails: {
 *         merchant: { name: "Acme Books", website: "https://books.example.com" },
 *         lineItems: [
 *           { sku: "book-42", quantity: 1, amount: { value: "24.99", currency: "USD" } },
 *         ],
 *         totalAmount: { value: "24.99", currency: "USD" },
 *       },
 *     });
 *     return HttpServerResponse.json({
 *       paymentIntentId: paymentIntent.paymentIntentId,
 *       status: paymentIntent.status,
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface CreatePaymentIntent extends Binding.Service<
  CreatePaymentIntent,
  "AWS.BedrockAgentCore.CreatePaymentIntent",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: CreatePaymentIntentRequest,
    ) => Effect.Effect<agentcore.CreatePaymentIntentResponse, agentcore.CreatePaymentIntentError>
  >
> {}
export const CreatePaymentIntent = Binding.Service<CreatePaymentIntent>(
  "AWS.BedrockAgentCore.CreatePaymentIntent",
);
