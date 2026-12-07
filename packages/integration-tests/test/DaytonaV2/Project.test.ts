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

/** A user-chosen project name, unique per test stage so users and worktrees don't collide. */
const projectName = (stage: string, what: string) =>
  `alchemy-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${what}`;

/** The project's monthly budget in cents, or `null` when none is set. */
const budgetOf = (projectId: string) =>
  cpAuth(projects.getProjectBudget({ project_id: projectId })).pipe(
    Effect.map((b) => b.monthly_limit_cents ?? null),
  );

// Budgets need the `project_budgets` entitlement, and switching a project to
// zero data retention is not offered yet; set these to run those lifecycles.
const budgetsEntitled = !!process.env.DAYTONA_TEST_PROJECT_BUDGET;
const zdrAvailable = !!process.env.DAYTONA_TEST_PROJECT_ZDR;

// Control-plane resources need a user session; a project API key can't manage
// them (the provider fails with UserSessionRequired). Sign the profile in with
// `alchemy profile edit --profile testing --add DaytonaV2`.
test.provider(
  "create a v2 project with limits and lifecycle defaults, update and rename in place, look it up, delete it",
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

      // A new name renames the project in place; `standard` is every
      // project's own data policy, so declaring it changes nothing.
      const name = projectName(stack.stage, "renamed");
      const renamedProps = {
        name,
        dataPolicy: "standard",
        limits: { maxConcurrentVms: 10 },
        lifecyclePolicy: { ephemeral: { idleTimeout: "30 minutes" } },
      } as const;
      const renamed = yield* stack.deploy(DaytonaV2.Project("Staging", renamedProps));
      expect(renamed.projectId).toBe(created.projectId);
      expect(renamed.name).toBe(name);
      expect(renamed.dataPolicy).toBe("standard");
      const observedRenamed = yield* find(created.projectId);
      expect(observedRenamed?.name).toBe(name);
      expect(observedRenamed?.data_policy).toBe("standard");
      expect(yield* settingsOf(created.projectId)).toEqual({
        maxConcurrentVms: 10,
        ephemeralIdleSeconds: 1800,
      });

      // A lookup by ID resolves the project without managing it.
      const looked = yield* stack.deploy(
        Effect.gen(function* () {
          yield* DaytonaV2.Project("Staging", renamedProps);
          const found = DaytonaV2.Project.lookup({ id: created.projectId });
          return { name: found.name, orgId: found.orgId };
        }),
      );
      expect(looked).toEqual({ name, orgId: created.orgId });

      // Pin the rejections that gate the budget and data policy lifecycles below.
      if (!budgetsEntitled) {
        const refused = yield* cpAuth(
          projects.setProjectBudget({ project_id: created.projectId, monthly_limit_cents: 1000 }),
        ).pipe(Effect.flip);
        expect(refused).toBeInstanceOf(projects.EntitlementRequired);
        expect(yield* budgetOf(created.projectId)).toBeNull();
      }
      if (!zdrAvailable) {
        const refused = yield* cpAuth(
          projects.setProjectDataPolicy({ project_id: created.projectId, data_policy: "zdr" }),
        ).pipe(Effect.flip);
        expect(refused).toBeInstanceOf(projects.FeatureNotEnabled);
      }

      yield* stack.destroy();
      expect(yield* find(created.projectId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(!budgetsEntitled)(
  "set, change and remove a v2 project's monthly budget in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Project("Budgeted", { monthlyBudgetCents: 10_000 }),
      );
      expect(created.monthlyBudgetCents).toBe(10_000);
      expect(yield* budgetOf(created.projectId)).toBe(10_000);

      const changed = yield* stack.deploy(
        DaytonaV2.Project("Budgeted", { monthlyBudgetCents: 25_000 }),
      );
      expect(changed.projectId).toBe(created.projectId);
      expect(changed.monthlyBudgetCents).toBe(25_000);
      expect(yield* budgetOf(created.projectId)).toBe(25_000);

      const removed = yield* stack.deploy(DaytonaV2.Project("Budgeted", {}));
      expect(removed.projectId).toBe(created.projectId);
      expect(removed.monthlyBudgetCents).toBeUndefined();
      expect(yield* budgetOf(created.projectId)).toBeNull();

      yield* stack.destroy();
      expect(yield* find(created.projectId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);

test.provider.skipIf(!zdrAvailable)(
  "switch a v2 project to zero data retention in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(DaytonaV2.Project("Private", {}));
      expect(created.dataPolicy).toBe("standard");

      const zdr = yield* stack.deploy(DaytonaV2.Project("Private", { dataPolicy: "zdr" }));
      expect(zdr.projectId).toBe(created.projectId);
      expect(zdr.dataPolicy).toBe("zdr");
      expect((yield* find(created.projectId))?.data_policy).toBe("zdr");

      yield* stack.destroy();
      expect(yield* find(created.projectId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
