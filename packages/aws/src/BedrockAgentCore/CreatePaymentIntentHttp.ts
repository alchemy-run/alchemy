import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import { CreatePaymentIntent } from "./CreatePaymentIntent.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const CreatePaymentIntentHttp = Layer.effect(
  CreatePaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.CreatePaymentIntent",
    operation: agentcore.createPaymentIntent,
    actions: ["bedrock-agentcore:CreatePaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
