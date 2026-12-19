import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:loadbalancing", "live"];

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

const nameOf = (stage: string, label: string) =>
  `alchemy-test-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${label}`;

test.provider(
  "create, update, and delete a load balancer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
        }),
      );
      expect(created.loadBalancerId).toEqual(expect.any(Number));
      expect(created.stickySession).toEqual("off");
      expect(created.originGroupBalancing).toEqual("round-robin");

      const fetched = yield* core.getLoadBalancer({ loadBalancerId: created.loadBalancerId });
      expect(fetched.Name).toEqual(created.name);
      expect(fetched.StickySessionType).toEqual(0);
      expect(fetched.OriginGroupLoadBalancingMethod).toEqual(1);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {
            stickySession: "cookie",
            originGroupBalancing: "geolocation",
          });
        }),
      );
      expect(updated.loadBalancerId).toEqual(created.loadBalancerId);
      expect(updated.stickySession).toEqual("cookie");
      expect(updated.originGroupBalancing).toEqual("geolocation");

      const refetched = yield* core.getLoadBalancer({ loadBalancerId: created.loadBalancerId });
      expect(refetched.StickySessionType).toEqual(1);
      expect(refetched.OriginGroupLoadBalancingMethod).toEqual(2);

      // Clearing the props restores the defaults.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
        }),
      );
      expect(cleared.loadBalancerId).toEqual(created.loadBalancerId);
      expect(cleared.stickySession).toEqual("off");
      expect(cleared.originGroupBalancing).toEqual("round-robin");

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.loadBalancerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the name changes, carrying its origin group and origin over",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (label: string) =>
        Effect.gen(function* () {
          const lb = yield* Bunny.LoadBalancing.LoadBalancer("Renamed", {
            name: nameOf(stack.stage, label),
          });
          const group = yield* Bunny.LoadBalancing.OriginGroup("Group", {
            loadBalancerId: lb.loadBalancerId,
          });
          const origin = yield* Bunny.LoadBalancing.Origin("Server", {
            loadBalancerId: lb.loadBalancerId,
            originGroupId: group.originGroupId,
            url: "https://example.com",
          });
          return { lb, groupName: group.name, originName: origin.name };
        });

      const first = yield* stack.deploy(program("before"));
      expect(first.lb.name).toEqual(nameOf(stack.stage, "before"));

      const second = yield* stack.deploy(program("after"));
      expect(second.lb.loadBalancerId).not.toEqual(first.lb.loadBalancerId);
      expect(second.lb.name).toEqual(nameOf(stack.stage, "after"));
      expect(yield* waitUntilGone(first.lb.loadBalancerId)).toEqual("gone");

      // The group and origin were unresolved at plan time; they follow the
      // load balancer into its replacement.
      const fetched = yield* core.getLoadBalancer({ loadBalancerId: second.lb.loadBalancerId });
      expect(
        (fetched.OriginGroups ?? []).map((group) => [
          group.Name,
          (group.Origins ?? []).map((origin) => origin.Name),
        ]),
      ).toEqual([[second.groupName, [second.originName]]]);

      const plan = yield* stack.plan(program("after"));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.lb.loadBalancerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
