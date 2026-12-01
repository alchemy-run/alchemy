import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { PaymentManager } from "./PaymentManager.ts";

export interface CreateBuyerApprovalUrlRequest extends Omit<
  agentcore.CreateBuyerApprovalUrlRequest,
  "paymentManagerArn"
> {}

/**
 * Creates the URL where the buyer approves a payment intent.
 *
 * The URL is opaque, expires at `expiresAt`, and approves only the intent's
 * current version. It is returned `Redacted` because whoever holds it can
 * approve the payment: hand it to the buyer and nobody else.
 *
 * Bind a {@link PaymentManager} inside a function runtime and provide
 * `AgentCore.CreateBuyerApprovalUrlHttp` on the Function effect to implement the binding
 * over the AgentCore data-plane API.
 *
 * ### Collecting Buyer Approval
 * **Example:** Send the Buyer an Approval URL
 * ```typescript
 * // init
 * const createBuyerApprovalUrl = yield* AgentCore.CreateBuyerApprovalUrl(payments);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const approval = yield* createBuyerApprovalUrl({
 *       userId: "user-1",
 *       paymentIntentId,
 *       // the origin of the page that embeds the approval flow
 *       parentOrigin: "https://shop.example.com",
 *     });
 *     return HttpServerResponse.json({
 *       approvalUrl: Redacted.value(approval.buyerApprovalUrl),
 *       expiresAt: approval.expiresAt,
 *     });
 *   }),
 * };
 * ```
 *
 * @binding
 */
export interface CreateBuyerApprovalUrl extends Binding.Service<
  CreateBuyerApprovalUrl,
  "AWS.BedrockAgentCore.CreateBuyerApprovalUrl",
  <R extends PaymentManager>(
    paymentManager: R,
  ) => Effect.Effect<
    (
      request: CreateBuyerApprovalUrlRequest,
    ) => Effect.Effect<
      agentcore.CreateBuyerApprovalUrlResponse,
      agentcore.CreateBuyerApprovalUrlError
    >
  >
> {}
export const CreateBuyerApprovalUrl = Binding.Service<CreateBuyerApprovalUrl>(
  "AWS.BedrockAgentCore.CreateBuyerApprovalUrl",
);
