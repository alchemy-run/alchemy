import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { InitiatePaymentIntent } from "./InitiatePaymentIntent.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const InitiatePaymentIntentHttp = Layer.effect(
  InitiatePaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.InitiatePaymentIntent",
    operation: agentcore.initiatePaymentIntent,
    actions: ["bedrock-agentcore:InitiatePaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
