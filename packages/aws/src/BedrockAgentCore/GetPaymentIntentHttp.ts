import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { GetPaymentIntent } from "./GetPaymentIntent.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const GetPaymentIntentHttp = Layer.effect(
  GetPaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.GetPaymentIntent",
    operation: agentcore.getPaymentIntent,
    actions: ["bedrock-agentcore:GetPaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
