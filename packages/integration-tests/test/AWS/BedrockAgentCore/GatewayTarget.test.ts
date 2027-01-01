import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import { Gateway, GatewayTarget } from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const toolHandlerPath = fileURLToPath(new URL("./fixtures/tool-handler.ts", import.meta.url));

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

// An ungated probe: the typed tag the read and delete paths depend on.
test.provider(
  "getGatewayTarget on a nonexistent gateway fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getGatewayTarget({
          gatewayIdentifier: "alchemy-nonexistent-probe-0000000000",
          targetId: "ABCDEFGHIJ",
        }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);

test.provider(
  "a Lambda Function is a gateway's tool: created, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (tool: { readonly description: string }) =>
        Effect.gen(function* () {
          const fn = yield* AWS.Lambda.Function("ToolFn", {
            main: toolHandlerPath,
            functionUrl: false,
          });
          const role = yield* Role("TargetGatewayRole", {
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
            // The gateway invokes the Function as its own role.
            inlinePolicies: {
              invoke: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Action: ["lambda:InvokeFunction"],
                    Resource: [fn.functionArn],
                  },
                ],
              },
            },
          });
          const gateway = yield* Gateway("ToolGateway", {
            roleArn: role.roleArn,
            authorizerType: "AWS_IAM",
          });
          const target = yield* GatewayTarget("Codes", {
            gatewayId: gateway.gatewayId,
            description: tool.description,
            targetConfiguration: {
              mcp: {
                lambda: {
                  lambdaArn: fn.functionArn,
                  toolSchema: {
                    inlinePayload: [
                      {
                        name: Redacted.make("lookup_code"),
                        description: Redacted.make("Look up the secret code for a word."),
                        inputSchema: {
                          type: "object",
                          properties: { word: { type: "string" } },
                          required: ["word"],
                        },
                      },
                    ],
                  },
                },
              },
            },
          });
          return { gateway, target, fn };
        });

      const first = yield* stack.deploy(program({ description: "Codes for words" }));
      expect(first.target.status).toBe("READY");
      expect(first.target.gatewayId).toBe(first.gateway.gatewayId);

      // Out of band: the target is on the gateway, as it was declared.
      const observed = yield* control.getGatewayTarget({
        gatewayIdentifier: first.gateway.gatewayId,
        targetId: first.target.targetId,
      });
      expect(text(observed.name)).toBe(first.target.name);
      expect(text(observed.description)).toBe("Codes for words");
      expect(observed.targetConfiguration).toMatchObject({
        mcp: { lambda: { lambdaArn: first.fn.functionArn } },
      });
      // Nothing was said about credentials: the gateway signs with its own role.
      expect(observed.credentialProviderConfigurations).toEqual([
        { credentialProviderType: "GATEWAY_IAM_ROLE" },
      ]);

      // Unchanged, a plan has nothing to do.
      expect(
        (yield* stack.plan(program({ description: "Codes for words" }))).resources.Codes?.action,
      ).toBe("noop");

      // A description changes in place: the same target.
      const second = yield* stack.deploy(program({ description: "Secret codes" }));
      expect(second.target.targetId).toBe(first.target.targetId);
      const updated = yield* control.getGatewayTarget({
        gatewayIdentifier: first.gateway.gatewayId,
        targetId: first.target.targetId,
      });
      expect(text(updated.description)).toBe("Secret codes");
      expect(updated.status).toBe("READY");

      yield* stack.destroy();

      // The gateway is gone, and its target with it.
      const gone = yield* control.getGateway({ gatewayIdentifier: first.gateway.gatewayId }).pipe(
        Effect.map(() => "exists"),
        Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("gone")),
      );
      expect(gone).toBe("gone");
    }),
  {
    tags: [
      "provider:aws",
      "provider:aws:bedrockagentcore",
      "provider:aws:lambda",
      "provider:aws:iam",
      "live",
    ],
    timeout: 600_000,
  },
);
