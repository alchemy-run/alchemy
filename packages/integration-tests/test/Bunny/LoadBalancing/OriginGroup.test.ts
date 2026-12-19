import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:loadbalancing", "live"];

const groupsOf = (loadBalancerId: number) =>
  core.getLoadBalancer({ loadBalancerId }).pipe(Effect.map((lb) => [...(lb.OriginGroups ?? [])]));

const waitUntilGone = (loadBalancerId: number) =>
  core.getLoadBalancer({ loadBalancerId }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("LoadBalancerNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const program = (props: Omit<Bunny.LoadBalancing.OriginGroupProps, "loadBalancerId">) =>
  Effect.gen(function* () {
    const lb = yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
    const group = yield* Bunny.LoadBalancing.OriginGroup("Group", {
      loadBalancerId: lb.loadBalancerId,
      ...props,
    });
    return { loadBalancerId: lb.loadBalancerId, group };
  });

test.provider(
  "create, update, replace, and delete an origin group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(program({}));
      const { loadBalancerId } = created;
      expect(created.group.loadBalancerId).toEqual(loadBalancerId);
      expect(created.group).toMatchObject({
        enabled: true,
        priority: 100,
        weight: 100,
        originBalancing: "round-robin",
        latitude: 0,
        longitude: 0,
        healthCheckPath: undefined,
      });
      const fetched = yield* groupsOf(loadBalancerId);
      expect(fetched.map((group) => [group.Id, group.Name])).toEqual([
        [created.group.originGroupId, created.group.name],
      ]);

      const changed = {
        enabled: false,
        priority: 5,
        weight: 40,
        originBalancing: "least-connections",
        latitude: 48.1,
        longitude: 11.5,
        healthCheckPath: "/health",
      } as const;
      const updated = yield* stack.deploy(program(changed));
      expect(updated.loadBalancerId).toEqual(loadBalancerId);
      expect(updated.group.originGroupId).toEqual(created.group.originGroupId);
      expect(updated.group).toMatchObject(changed);
      const [refetched] = yield* groupsOf(loadBalancerId);
      expect(refetched).toMatchObject({
        Id: created.group.originGroupId,
        Enabled: false,
        Priority: 5,
        Weight: 40,
        OriginLoadBalancingMethod: 2,
        Latitude: 48.1,
        Longitude: 11.5,
        HealthCheckSettings: { Enabled: true, Path: "/health" },
      });

      // Clearing the props restores the defaults and turns the health check off.
      const cleared = yield* stack.deploy(program({}));
      expect(cleared.group.originGroupId).toEqual(created.group.originGroupId);
      expect(cleared.group).toMatchObject({
        enabled: true,
        priority: 100,
        weight: 100,
        originBalancing: "round-robin",
        latitude: 0,
        longitude: 0,
        healthCheckPath: undefined,
      });
      const [reset] = yield* groupsOf(loadBalancerId);
      expect(reset.HealthCheckSettings?.Enabled).toEqual(false);

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(program({}));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // A new name is a new group in the same load balancer; the old one goes.
      const renamed = yield* stack.deploy(program({ name: "renamed" }));
      expect(renamed.loadBalancerId).toEqual(loadBalancerId);
      expect(renamed.group.originGroupId).not.toEqual(created.group.originGroupId);
      const afterRename = yield* groupsOf(loadBalancerId);
      expect(afterRename.map((group) => [group.Id, group.Name])).toEqual([
        [renamed.group.originGroupId, "renamed"],
      ]);

      // Removing the group from the stack deletes it and keeps the load balancer.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
        }),
      );
      expect(yield* groupsOf(loadBalancerId)).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(loadBalancerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
