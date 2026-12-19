import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:loadbalancing", "live"];

/** Every origin of the load balancer, with the id of the group that holds it. */
const originsOf = (loadBalancerId: number) =>
  core
    .getLoadBalancer({ loadBalancerId })
    .pipe(
      Effect.map((lb) =>
        (lb.OriginGroups ?? []).flatMap((group) =>
          (group.Origins ?? []).map((origin) => ({ groupId: group.Id, ...origin })),
        ),
      ),
    );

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

const program = (
  group: "primary" | "backup",
  props: Omit<Bunny.LoadBalancing.OriginProps, "loadBalancerId" | "originGroupId">,
) =>
  Effect.gen(function* () {
    const lb = yield* Bunny.LoadBalancing.LoadBalancer("Balancer", {});
    const primary = yield* Bunny.LoadBalancing.OriginGroup("Primary", {
      loadBalancerId: lb.loadBalancerId,
    });
    const backup = yield* Bunny.LoadBalancing.OriginGroup("Backup", {
      loadBalancerId: lb.loadBalancerId,
      priority: 200,
    });
    const origin = yield* Bunny.LoadBalancing.Origin("Server", {
      loadBalancerId: lb.loadBalancerId,
      originGroupId: (group === "primary" ? primary : backup).originGroupId,
      ...props,
    });
    return {
      loadBalancerId: lb.loadBalancerId,
      primaryId: primary.originGroupId,
      backupId: backup.originGroupId,
      origin,
    };
  });

test.provider(
  "create, update, move, and delete an origin",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(program("primary", { url: "https://example.com" }));
      const { loadBalancerId, primaryId, backupId } = created;
      expect(created.origin).toMatchObject({
        loadBalancerId,
        originGroupId: primaryId,
        enabled: true,
        weight: 100,
        type: "standard",
        url: "https://example.com",
        hostHeader: undefined,
        verifySsl: true,
      });
      const [fetched] = yield* originsOf(loadBalancerId);
      expect(fetched).toMatchObject({
        groupId: primaryId,
        Id: created.origin.originId,
        Name: created.origin.name,
        OriginType: 0,
        StandardOrigin: { OriginUrl: "https://example.com", VerifySsl: true },
      });

      const changed = {
        url: "https://example.org:8443/api",
        hostHeader: "api.example.org",
        verifySsl: false,
        weight: 7,
        enabled: false,
      };
      const updated = yield* stack.deploy(program("primary", changed));
      expect(updated.origin.originId).toEqual(created.origin.originId);
      expect(updated.origin).toMatchObject(changed);
      const [refetched] = yield* originsOf(loadBalancerId);
      expect(refetched).toMatchObject({
        Id: created.origin.originId,
        Weight: 7,
        Enabled: false,
        StandardOrigin: {
          OriginUrl: "https://example.org:8443/api",
          HostHeader: "api.example.org",
          VerifySsl: false,
        },
      });

      // Clearing the props restores the defaults, the host header included.
      const cleared = yield* stack.deploy(program("primary", { url: "https://example.com" }));
      expect(cleared.origin.originId).toEqual(created.origin.originId);
      expect(cleared.origin).toMatchObject({
        enabled: true,
        weight: 100,
        url: "https://example.com",
        hostHeader: undefined,
        verifySsl: true,
      });

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(program("primary", { url: "https://example.com" }));
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual([
        "noop",
        "noop",
        "noop",
        "noop",
      ]);

      // An origin can't change groups in place: moving it replaces it.
      const moved = yield* stack.deploy(program("backup", { url: "https://example.com" }));
      expect(moved.loadBalancerId).toEqual(loadBalancerId);
      expect(moved.origin.originId).not.toEqual(created.origin.originId);
      expect(moved.origin.originGroupId).toEqual(backupId);
      const afterMove = yield* originsOf(loadBalancerId);
      expect(afterMove.map((origin) => [origin.groupId, origin.Id])).toEqual([
        [backupId, moved.origin.originId],
      ]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(loadBalancerId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
