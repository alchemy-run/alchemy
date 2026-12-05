import * as AWS from "@alchemy.run/aws";
import { Gateway } from "@alchemy.run/aws/BedrockAgentCore";
import { WorkloadIdentityProvider, WorkloadIdentityTemplate } from "@alchemy.run/aws/IAM";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

// The stage as one DNS label: every user and worktree gets domains of its own.
const domainLabel = Core.resolveStage({})
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .slice(-40)
  .replace(/^-+|-+$/g, "");

// Ungated typed-error probe.
test.provider(
  "getGateway on a nonexistent id fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getGateway({ gatewayIdentifier: "alchemy-nonexistent-probe-0000000000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);

const assertGatewayGone = (gatewayIdentifier: string) =>
  Effect.gen(function* () {
    const status = yield* control.getGateway({ gatewayIdentifier }).pipe(
      Effect.map((r) => r.status as string),
      Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE" as string)),
    );
    if (status !== "GONE") {
      return yield* Effect.fail(new Error(`gateway still exists (status: ${status})`));
    }
  }).pipe(
    Effect.retry({ schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(12)]) }),
  );

const gatewayStack = (description: string) =>
  Effect.gen(function* () {
    const role = yield* Role("GatewayRole", {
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
    const gateway = yield* Gateway("McpGateway", {
      description,
      roleArn: role.roleArn,
      authorizerType: "AWS_IAM",
      tags: { fixture: "agentcore-gateway" },
    });
    return { gateway };
  });

test.provider(
  "create IAM-authorized MCP gateway, verify, update description, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { gateway } = yield* stack.deploy(gatewayStack("initial"));

      expect(gateway.gatewayId).toBeTruthy();
      expect(gateway.gatewayArn).toContain(":gateway/");
      expect(gateway.status).toBe("READY");
      expect(gateway.gatewayUrl).toBeTruthy();

      // out-of-band verification via distilled
      const observed = yield* control.getGateway({ gatewayIdentifier: gateway.gatewayId });
      expect(observed.status).toBe("READY");
      expect(observed.authorizerType).toBe("AWS_IAM");
      expect(observed.protocolType).toBe("MCP");

      // update in place — same gateway id, new description
      const { gateway: updated } = yield* stack.deploy(gatewayStack("updated"));
      expect(updated.gatewayId).toBe(gateway.gatewayId);
      const observedUpdated = yield* control.getGateway({ gatewayIdentifier: gateway.gatewayId });
      const description = observedUpdated.description;
      expect(
        description !== undefined && Redacted.isRedacted(description)
          ? Redacted.value(description)
          : description,
      ).toBe("updated");

      yield* stack.destroy();
      yield* assertGatewayGone(gateway.gatewayId);
    }),
  {
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:iam", "live"],
    timeout: 240_000,
  },
);

test.provider(
  "a gateway is named by a workload identity template, and keeps it across updates",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Effect.gen(function* () {
          const role = yield* Role("IdentityGatewayRole", {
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
          const provider = yield* WorkloadIdentityProvider("GatewayIdentities", {
            trustDomain: `gateway.${domainLabel}.alchemy.test`,
          });
          const template = yield* WorkloadIdentityTemplate("GatewayIdentity", {
            workloadIdentityProviderArn: provider.workloadIdentityProviderArn,
            definition: "bedrock-agentcore.amazonaws.com/gateway/account-provider-default:1",
          });
          const gateway = yield* Gateway("IdentityGateway", {
            description,
            roleArn: role.roleArn,
            authorizerType: "AWS_IAM",
            workloadIdentityTemplateArn: template.workloadIdentityTemplateArn,
          });
          return { gateway, template };
        });

      const { gateway, template } = yield* stack.deploy(program("initial"));
      expect(gateway.workloadIdentityTemplateArn).toBe(template.workloadIdentityTemplateArn);

      // Out of band: the gateway is pointed at the template.
      const observed = yield* control.getGateway({ gatewayIdentifier: gateway.gatewayId });
      expect(observed.workloadIdentityTemplateArn).toBe(template.workloadIdentityTemplateArn);

      // Unchanged, a plan has nothing to do.
      expect((yield* stack.plan(program("initial"))).resources.IdentityGateway?.action).toBe(
        "noop",
      );

      // An unrelated update keeps the template.
      const updated = yield* stack.deploy(program("described again"));
      expect(updated.gateway.gatewayId).toBe(gateway.gatewayId);
      const after = yield* control.getGateway({ gatewayIdentifier: gateway.gatewayId });
      expect(
        Redacted.isRedacted(after.description)
          ? Redacted.value(after.description)
          : after.description,
      ).toBe("described again");
      expect(after.workloadIdentityTemplateArn).toBe(template.workloadIdentityTemplateArn);

      yield* stack.destroy();
      yield* assertGatewayGone(gateway.gatewayId);
    }),
  {
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:iam", "live"],
    timeout: 600_000,
  },
);
