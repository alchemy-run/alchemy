import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { CapturePaymentIntent } from "./CapturePaymentIntent.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const CapturePaymentIntentHttp = Layer.effect(
  CapturePaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.CapturePaymentIntent",
    operation: agentcore.capturePaymentIntent,
    actions: ["bedrock-agentcore:CapturePaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
