import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/network-policies";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "assign a profile to a single container build project",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Depot.Build.Project("Images", {});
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
      const current = yield* Api.listAssignments({ profileId: deployed.profileId });
      expect(current.assignments.map(({ assignmentId }) => assignmentId)).toContain(
        deployed.assignmentId,
      );
      expect(deployed.projectId).not.toBe("");

      yield* stack.destroy();
      const after = yield* Api.listAssignments({ product: "NETWORK_PRODUCT_CONTAINER_BUILDS" });
      expect(
        after.assignments.some(({ assignmentId }) => assignmentId === deployed.assignmentId),
      ).toBe(false);
    }),
  { timeout: 90_000 },
);
