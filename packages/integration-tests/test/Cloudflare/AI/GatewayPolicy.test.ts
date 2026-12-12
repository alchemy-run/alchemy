import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as aiGateway from "@distilled.cloud/cloudflare/ai-gateway";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Cloudflare.providers() });

test.provider(
  "edit a gateway budget in place and remove only the policy this stack owns",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const budget = {
        action: {
          type: "limit",
          amount: 15,
          technique: "named-interval",
          period: "monthly",
          alerts: [{ percentage: 80 }],
        },
      } satisfies Pick<Cloudflare.AI.GatewayPolicyProps, "action">;
      const program = (
        rule?: Pick<Cloudflare.AI.GatewayPolicyProps, "action" | "resource" | "enabled">,
      ) =>
        Effect.gen(function* () {
          const gateway = yield* Cloudflare.AI.Gateway("PolicyGateway", { authentication: true });
          const policy =
            rule &&
            (yield* Cloudflare.AI.GatewayPolicy("Policy", {
              gatewayId: gateway.gatewayId,
              name: "Team",
              actor: "team:{metadata.team_id}",
              ...rule,
            }));
          return { gateway, policy };
        });

      const initial = yield* stack.deploy(program(budget));
      const { gatewayId, accountId } = initial.gateway;
      const parent = { gatewayId, accountId };
      const id = initial.policy!.policyId;
      const live = yield* aiGateway.getPolicy({ ...parent, id });
      expect(live.enabled).toBe(true);
      expect(live.action).toMatchObject({
        type: "limit",
        amount: 15,
        period: "monthly",
        alerts: [{ percentage: 80 }],
      });
      expect((yield* stack.plan(program(budget))).resources.Policy.action).toBe("noop");

      const other = yield* aiGateway.createPolicy({
        ...parent,
        name: "Team",
        actor: "all",
        condition: "true",
        resource: {},
        action: { type: "no-limit" },
      });
      const updated = yield* stack.deploy(
        program({
          resource: { models: ["anthropic/claude-opus-*"] },
          action: { type: "block" },
          enabled: false,
        }),
      );
      expect(updated.policy!.policyId).toBe(id);
      const blocked = yield* aiGateway.getPolicy({ ...parent, id });
      expect(blocked.enabled).toBe(false);
      expect(blocked.resource.models).toEqual(["anthropic/claude-opus-*"]);
      expect(blocked.action.type).toBe("block");

      const provider = yield* Provider.findProvider(Cloudflare.AI.GatewayPolicy);
      expect(
        (yield* provider.list()).some((p) => p.policyId === id && p.gatewayId === gatewayId),
      ).toBe(true);

      yield* stack.deploy(program(budget));
      const restored = yield* aiGateway.getPolicy({ ...parent, id });
      expect(restored.enabled).toBe(true);
      expect(restored.resource).toEqual({});

      yield* stack.deploy(program());
      const remaining = yield* aiGateway.listPolicies(parent);
      expect(remaining.map((p) => p.id)).toEqual([other.id]);
      yield* aiGateway.deletePolicy({ ...parent, id: other.id });
      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:ai", "live"] },
);

test.provider(
  "recover a missing policy and replace it when moving to a different gateway",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (move: boolean, enabled: boolean) =>
        Effect.gen(function* () {
          const first = yield* Cloudflare.AI.Gateway("First", { authentication: true });
          const second = yield* Cloudflare.AI.Gateway("Second", { authentication: true });
          const policy = yield* Cloudflare.AI.GatewayPolicy("Window", {
            gatewayId: move ? second.gatewayId : first.gatewayId,
            actor: "all",
            action: { type: "limit", technique: "sliding", window: 3600, amount: 10 },
            enabled,
          });
          return { policy };
        });

      const { policy } = yield* stack.deploy(program(false, true));
      const { accountId, gatewayId, policyId } = policy;
      yield* aiGateway.deletePolicy({ accountId, gatewayId, id: policyId });
      const healed = yield* stack.deploy(program(false, false));
      expect(healed.policy.policyId).not.toBe(policyId);
      expect(healed.policy.enabled).toBe(false);

      const moved = yield* stack.deploy(program(true, false));
      expect(moved.policy.gatewayId).not.toBe(gatewayId);
      expect(moved.policy.policyId).not.toBe(healed.policy.policyId);
      expect(yield* aiGateway.listPolicies({ accountId, gatewayId })).toHaveLength(0);
      expect(
        (yield* aiGateway.getPolicy({
          accountId,
          gatewayId: moved.policy.gatewayId,
          id: moved.policy.policyId,
        })).name,
      ).toBe(moved.policy.name);
      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:ai", "live"] },
);
