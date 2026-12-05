import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as projects from "@distilled.cloud/daytona-v2/projects";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (projectId: string) =>
  DaytonaV2.withControlPlaneAuth("DaytonaV2.Project.test")(
    projects
      .getProject({ project_id: projectId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Set DAYTONA_JWT_TOKEN and
// DAYTONA_PROJECT_ID to run this.
test.provider.skipIf(!process.env.DAYTONA_JWT_TOKEN)(
  "create a v2 project with limits and lifecycle defaults, update in place, delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Project("Staging", {
          limits: { maxConcurrentVms: 5 },
          lifecyclePolicy: {
            ephemeral: { idleTimeout: "15 minutes" },
          },
        }),
      );
      expect(created.projectId).toBeDefined();
      const observed = yield* find(created.projectId);
      expect(observed?.name).toBe(created.name);

      const updated = yield* stack.deploy(
        DaytonaV2.Project("Staging", {
          limits: { maxConcurrentVms: 10 },
          lifecyclePolicy: {
            ephemeral: { idleTimeout: "30 minutes" },
          },
        }),
      );
      expect(updated.projectId).toBe(created.projectId);

      yield* stack.destroy();
      expect(yield* find(created.projectId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
