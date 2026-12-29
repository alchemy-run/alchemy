import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Output from "alchemy/Output";
import * as Layer from "effect/Layer";
import { makeAgentCoreHttpBinding } from "./BindingHttp.ts";
import type { Harness } from "./Harness.ts";
import { InvokeAgentRuntimeCommand } from "./InvokeAgentRuntimeCommand.ts";
import type { Runtime } from "./Runtime.ts";

const arnOf = (target: Runtime | Harness) =>
  target.Type === "AWS.BedrockAgentCore.Harness" ? target.harnessArn : target.agentRuntimeArn;

export const InvokeAgentRuntimeCommandHttp = Layer.effect(
  InvokeAgentRuntimeCommand,
  makeAgentCoreHttpBinding({
    tag: "AWS.BedrockAgentCore.InvokeAgentRuntimeCommand",
    operation: agentcore.invokeAgentRuntimeCommand,
    actions: ["bedrock-agentcore:InvokeAgentRuntimeCommand"],
    requestKey: "agentRuntimeArn",
    // A harness's sessions are sessions of a runtime the service keeps
    // for it, and are reached by the harness's own ARN.
    identifier: (target: Runtime | Harness) => arnOf(target),
    arns: (target: Runtime | Harness) => [
      arnOf(target),
      // qualified invocations target a runtime endpoint sub-resource.
      Output.interpolate`${arnOf(target)}/runtime-endpoint/*`,
    ],
  }),
);
