import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import type { Harness } from "./Harness.ts";
import { InvokeHarness } from "./InvokeHarness.ts";

export const InvokeHarnessHttp = Layer.effect(
  InvokeHarness,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.InvokeHarness",
    operation: agentcore.invokeHarness,
    // A harness runs on a runtime: the service checks both actions on its ARN.
    actions: ["bedrock-agentcore:InvokeHarness", "bedrock-agentcore:InvokeAgentRuntime"],
    requestKey: "harnessArn",
    identifier: (harness: Harness) => harness.harnessArn,
    arns: (harness: Harness) => [harness.harnessArn],
  }),
);
