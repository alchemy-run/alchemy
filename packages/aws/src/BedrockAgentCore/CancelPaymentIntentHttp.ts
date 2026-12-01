import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { CancelPaymentIntent } from "./CancelPaymentIntent.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const CancelPaymentIntentHttp = Layer.effect(
  CancelPaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.CancelPaymentIntent",
    operation: agentcore.cancelPaymentIntent,
    actions: ["bedrock-agentcore:CancelPaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
