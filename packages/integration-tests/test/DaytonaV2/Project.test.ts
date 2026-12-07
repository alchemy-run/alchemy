import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as projects from "@distilled.cloud/daytona/v2/projects";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const cpAuth = DaytonaV2.withControlPlaneAuth("DaytonaV2.Project.test");

const find = (projectId: string) =>
  cpAuth(
    projects
      .getProject({ project_id: projectId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

/** The project's concurrent sandbox limit and ephemeral idle timeout, read from Daytona. */
const settingsOf = (projectId: string) =>
  Effect.all({
    maxConcurrentVms: cpAuth(projects.getProjectLimits({ project_id: projectId })).pipe(
      Effect.map((l) => l.sandboxes.concurrent.limit),
    ),
    ephemeralIdleSeconds: cpAuth(
      projects.getProjectLifecyclePolicy({ project_id: projectId }),
    ).pipe(Effect.map((p) => p.policy.ephemeral.idle_timeout_seconds)),
  });

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
test.provider(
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
      const observed = yield* find(created.projectId);
      expect(observed?.id).toBe(created.projectId);
      expect(observed?.name).toBe(created.name);
      expect(yield* settingsOf(created.projectId)).toEqual({
        maxConcurrentVms: 5,
        ephemeralIdleSeconds: 900,
      });

      const updated = yield* stack.deploy(
        DaytonaV2.Project("Staging", {
          limits: { maxConcurrentVms: 10 },
          lifecyclePolicy: {
            ephemeral: { idleTimeout: "30 minutes" },
          },
        }),
      );
      expect(updated.projectId).toBe(created.projectId);
      expect(yield* settingsOf(created.projectId)).toEqual({
        maxConcurrentVms: 10,
        ephemeralIdleSeconds: 1800,
      });

      yield* stack.destroy();
      expect(yield* find(created.projectId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
