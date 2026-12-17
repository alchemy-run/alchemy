import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { CreateBuyerApprovalUrl } from "./CreateBuyerApprovalUrl.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const CreateBuyerApprovalUrlHttp = Layer.effect(
  CreateBuyerApprovalUrl,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.CreateBuyerApprovalUrl",
    operation: agentcore.createBuyerApprovalUrl,
    actions: ["bedrock-agentcore:CreateBuyerApprovalUrl"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
