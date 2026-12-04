import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { AuthorizePaymentIntent } from "./AuthorizePaymentIntent.ts";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import type { PaymentManager } from "./PaymentManager.ts";

export const AuthorizePaymentIntentHttp = Layer.effect(
  AuthorizePaymentIntent,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.AuthorizePaymentIntent",
    operation: agentcore.authorizePaymentIntent,
    actions: ["bedrock-agentcore:AuthorizePaymentIntent"],
    requestKey: "paymentManagerArn",
    identifier: (paymentManager: PaymentManager) => paymentManager.paymentManagerArn,
    arns: (paymentManager: PaymentManager) => [paymentManager.paymentManagerArn],
  }),
);
