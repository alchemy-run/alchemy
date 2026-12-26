import * as AWS from "@alchemy.run/aws";
import {
  Gateway,
  GatewayRateLimit,
  GatewayRule,
  GatewayTarget,
} from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

test.provider(
  "a gateway rule routes matching requests to a target: declared, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { readonly priority: number; readonly note: string }) =>
        Effect.gen(function* () {
          const role = yield* Role("RuleGatewayRole", {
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
          });
          const gateway = yield* Gateway("RuleGateway", {
            roleArn: role.roleArn,
            authorizerType: "AWS_IAM",
            protocolType: "HTTP",
          });
          // A rule routes to targets that speak HTTP, not MCP.
          const target = yield* GatewayTarget("RuleUpstream", {
            gatewayId: gateway.gatewayId,
            targetConfiguration: {
              http: { passthrough: { endpoint: "https://example.com", protocolType: "CUSTOM" } },
            },
            // The gateway signs what it forwards as its own role.
            credentialProviderConfigurations: [
              {
                credentialProviderType: "GATEWAY_IAM_ROLE",
                credentialProvider: { iamCredentialProvider: { service: "execute-api" } },
              },
            ],
          });
          const rule = yield* GatewayRule("Beta", {
            gatewayIdentifier: gateway.gatewayId,
            priority: options.priority,
            description: options.note,
            // A path is a target's name: every request for that target.
            conditions: [{ matchPaths: { anyOf: [Output.interpolate`/${target.name}/*`] } }],
            actions: [
              {
                routeToTarget: {
                  staticRoute: { targetName: Output.map(target.name, Redacted.make) },
                },
              },
            ],
          });
          // What one target may be sent in a period.
          const limit = yield* GatewayRateLimit("PerTarget", {
            gatewayIdentifier: gateway.gatewayId,
            description: options.note,
            dimensionKeys: ["targetName"],
            entries: [
              {
                dimensions: { targetName: target.name },
                requests: [{ rate: options.priority, period: "second" }],
              },
            ],
          });
          return { gateway, target, rule, limit };
        });

      const first = yield* stack.deploy(program({ priority: 10, note: "first" }));
      expect(first.rule.status).toBe("ACTIVE");
      const stored = yield* control.getGatewayRule({
        gatewayIdentifier: first.gateway.gatewayId,
        ruleId: first.rule.ruleId,
      });
      expect(stored.priority).toBe(10);
      expect(stored.conditions).toEqual([{ matchPaths: { anyOf: [`/${first.target.name}/*`] } }]);

      const limited = yield* control.getGatewayRateLimit({
        gatewayIdentifier: first.gateway.gatewayId,
        rateLimitId: first.limit.rateLimitId,
      });
      expect(limited.entries[0]?.requests).toEqual([{ rate: 10, period: "second" }]);

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program({ priority: 10, note: "first" }));
      expect(unchanged.resources.Beta?.action).toBe("noop");
      expect(unchanged.resources.PerTarget?.action).toBe("noop");

      // Another priority and description are stored on the same rule.
      const second = yield* stack.deploy(program({ priority: 20, note: "second" }));
      expect(second.rule.ruleId).toBe(first.rule.ruleId);
      const changed = yield* control.getGatewayRule({
        gatewayIdentifier: first.gateway.gatewayId,
        ruleId: first.rule.ruleId,
      });
      expect(changed.priority).toBe(20);
      expect(changed.conditions).toEqual([{ matchPaths: { anyOf: [`/${first.target.name}/*`] } }]);
      expect(changed.description).toBe("second");
      // Another rate is stored on the same limit.
      expect(second.limit.rateLimitId).toBe(first.limit.rateLimitId);
      const relimited = yield* control.getGatewayRateLimit({
        gatewayIdentifier: first.gateway.gatewayId,
        rateLimitId: first.limit.rateLimitId,
      });
      expect(relimited.entries[0]?.requests).toEqual([{ rate: 20, period: "second" }]);
      expect(relimited.description).toBe("second");

      yield* stack.destroy();
      const rule = yield* Effect.flip(
        control.getGatewayRule({
          gatewayIdentifier: first.gateway.gatewayId,
          ruleId: first.rule.ruleId,
        }),
      );
      expect(rule._tag).toBe("ResourceNotFoundException");
      const gone = yield* Effect.flip(
        control.getGateway({ gatewayIdentifier: first.gateway.gatewayId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags },
);
