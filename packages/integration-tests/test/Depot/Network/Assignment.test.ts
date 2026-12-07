import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/network-policies";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "move an egress assignment to a new container build project",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (move: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const initial = yield* Depot.Build.Project("Images", {});
            const project = move ? yield* Depot.Build.Project("NewImages", {}) : initial;
            const profile = yield* Depot.Network.Profile("Egress", {
              ruleSet: { defaultAction: "NETWORK_ACTION_ALLOW", rules: [] },
            });
            return yield* Depot.Network.Assignment("ProjectEgress", {
              profileId: profile.profileId,
              product: "NETWORK_PRODUCT_CONTAINER_BUILDS",
              projectId: project.projectId,
            });
          }),
        );
      const original = yield* deploy(false);
      const moved = yield* deploy(true);
      expect(moved.projectId).not.toBe(original.projectId);
      expect(moved.assignmentId).not.toBe(original.assignmentId);
      const current = yield* Api.listAssignments({ profileId: moved.profileId });
      const ids = current.assignments.map(({ assignmentId }) => assignmentId);
      expect(ids).toContain(moved.assignmentId);
      expect(ids).not.toContain(original.assignmentId);

      yield* stack.destroy();
      const after = yield* Api.listAssignments({ product: "NETWORK_PRODUCT_CONTAINER_BUILDS" });
      expect(
        after.assignments.some(({ assignmentId }) => assignmentId === moved.assignmentId),
      ).toBe(false);
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
