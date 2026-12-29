import * as AWS from "@alchemy.run/aws";
import { Gateway, Policy, PolicyEngine } from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

// Ungated probes: the typed tags the read and delete paths depend on.
test.provider(
  "getPolicyEngine and getPolicy on nonexistent ids fail with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const engine = yield* Effect.flip(
        control.getPolicyEngine({ policyEngineId: "alchemy_nonexistent_probe-0000000000" }),
      );
      expect(engine._tag).toBe("ResourceNotFoundException");
      const policy = yield* Effect.flip(
        control.getPolicy({
          policyEngineId: "alchemy_nonexistent_probe-0000000000",
          policyId: "alchemy_nonexistent_probe-0000000000",
        }),
      );
      expect(policy._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "a gateway checks its tool calls against an engine's policy: attached, changed in place, detached",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: {
        /** A condition added to the statement, which never changes what it permits. */
        readonly when: string;
        readonly mode: "LOG_ONLY" | "ENFORCE" | undefined;
      }) =>
        Effect.gen(function* () {
          const engine = yield* PolicyEngine("Rules", { description: "What the tools may do." });
          const role = yield* Role("PolicyGatewayRole", {
            assumeRolePolicyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "bedrock-agentcore.amazonaws.com" },
                  Action: ["sts:AssumeRole"],
                },
              ],
            },
            // The gateway reads the engine and asks it about each call.
            inlinePolicies: {
              policy: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Action: [
                      "bedrock-agentcore:GetPolicyEngine",
                      "bedrock-agentcore:AuthorizeAction",
                      "bedrock-agentcore:PartiallyAuthorizeActions",
                    ],
                    Resource: ["*"],
                  },
                ],
              },
            },
          });
          const gateway = yield* Gateway("PolicyGateway", {
            roleArn: role.roleArn,
            authorizerType: "AWS_IAM",
            policyEngineConfiguration:
              options.mode === undefined
                ? undefined
                : { arn: engine.policyEngineArn, mode: options.mode },
          });
          // Every tool of the gateway: an enforcing engine refuses what no policy permits.
          const policy = yield* Policy("AllowTools", {
            policyEngineId: engine.policyEngineId,
            description: "Every tool of the gateway.",
            statement: Output.interpolate`permit(principal, action, resource == AgentCore::Gateway::"${gateway.gatewayArn}")${options.when};`,
            // The service reports a policy that permits everything as a finding.
            validationMode: "IGNORE_ALL_FINDINGS",
          });
          return { engine, gateway, policy };
        });

      const statement = (policyEngineId: string, policyId: string) =>
        Effect.map(
          control.getPolicy({ policyEngineId, policyId }),
          (found) => found.definition.cedar?.statement ?? found.definition.policy?.statement ?? "",
        );
      const attached = (gatewayIdentifier: string) =>
        Effect.map(
          control.getGateway({ gatewayIdentifier }),
          (found) => found.policyEngineConfiguration,
        );

      // Attached, logging only.
      const first = yield* stack.deploy(program({ when: "", mode: "LOG_ONLY" }));
      expect(first.engine.policyEngineArn).toContain(":policy-engine/");
      expect(first.policy.status).toBe("ACTIVE");
      expect(yield* statement(first.engine.policyEngineId, first.policy.policyId)).toContain(
        `resource == AgentCore::Gateway::"${first.gateway.gatewayArn}"`,
      );
      expect(yield* attached(first.gateway.gatewayId)).toEqual({
        arn: first.engine.policyEngineArn,
        mode: "LOG_ONLY",
      });

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program({ when: "", mode: "LOG_ONLY" }));
      expect(unchanged.resources.AllowTools?.action).toBe("noop");
      expect(unchanged.resources.Rules?.action).toBe("noop");

      // Another statement is stored on the same policy, and the gateway enforces.
      const second = yield* stack.deploy(program({ when: " when { true }", mode: "ENFORCE" }));
      expect(second.policy.policyId).toBe(first.policy.policyId);
      expect(yield* statement(second.engine.policyEngineId, second.policy.policyId)).toContain(
        "when { true }",
      );
      expect(yield* attached(second.gateway.gatewayId)).toEqual({
        arn: first.engine.policyEngineArn,
        mode: "ENFORCE",
      });

      // Removing the prop detaches the engine.
      const third = yield* stack.deploy(program({ when: " when { true }", mode: undefined }));
      expect(yield* attached(third.gateway.gatewayId)).toBeUndefined();

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getPolicyEngine({ policyEngineId: first.engine.policyEngineId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags },
);
