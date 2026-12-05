import * as Convex from "@alchemy.run/convex";
import { fromDeployment } from "@alchemy.run/convex/Credentials";
import { EnvironmentVariables } from "@alchemy.run/convex/EnvironmentVariables";
import { envChanges, envHash } from "@alchemy.run/convex/internal/env";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as deployments from "@distilled.cloud/convex/deployment";
import * as management from "@distilled.cloud/convex/management";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { isActionState, State } from "alchemy/State/State";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { onDeployment, projectsNamed, testName } from "./support.ts";

const { test } = Test.make({ providers: Convex.providers() });
const options = {
  tags: ["provider:convex", "provider:convex:environmentvariables", "live"],
  timeout: 180_000,
};

const app = (name: string, env: Record<string, string | Redacted.Redacted<string>>) =>
  Effect.gen(function* () {
    const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
    const deployment = yield* Convex.Deployment("Deployment", { project, type: "preview" });
    const key = yield* Convex.DeployKey("Key", { deployment });
    const variables = yield* EnvironmentVariables("Env", {
      url: deployment.url,
      token: key.value,
      env,
    });
    return { deployment, key, variables };
  });

const on = (url: string, token: Redacted.Redacted<string>) =>
  Effect.provide(fromDeployment({ url, token }));

const variables = (url: string, token: Redacted.Redacted<string>) =>
  deployments.listEnvironmentVariables({}).pipe(
    on(url, token),
    Effect.map((result) => result.environmentVariables),
  );

/** The variables on a deployment, read with the test token. */
const live = (url: string) =>
  onDeployment(url, deployments.listEnvironmentVariables({})).pipe(
    Effect.map((result) => result.environmentVariables),
  );

const row = (plan: { resources: Record<string, any> }) =>
  Object.values(plan.resources).find(
    (entry) => entry.resource.Type === "Convex.EnvironmentVariables",
  );

test.provider(
  "sets, updates and removes managed variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-sync");
      const first = yield* stack.deploy(app(name, { A: "1", B: "2" }));
      const read = () => variables(first.deployment.url, first.key.value);
      expect(yield* read()).toEqual({ A: "1", B: "2" });

      yield* stack.deploy(app(name, { A: "3" }));
      expect(yield* read()).toEqual({ A: "3" });

      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "keeps a variable set by hand",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-hand");
      const first = yield* stack.deploy(app(name, { A: "1" }));
      yield* deployments
        .updateEnvironmentVariables({ changes: [{ name: "HAND", value: "kept" }] })
        .pipe(on(first.deployment.url, first.key.value));

      yield* stack.deploy(app(name, { A: "2" }));
      yield* stack.deploy(app(name, {}));
      expect(yield* variables(first.deployment.url, first.key.value)).toEqual({ HAND: "kept" });

      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a move to another deployment leaves that deployment's own variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-move");
      const moved = (target: "A" | "B", env: Record<string, string>) =>
        Effect.gen(function* () {
          const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
          const a = yield* Convex.Deployment("A", { project, type: "dev" });
          const b = yield* Convex.Deployment("B", { project, type: "dev" });
          const keyA = yield* Convex.DeployKey("KeyA", { deployment: a });
          // The key of the new target is made by the deploy that moves.
          const key = target === "A" ? keyA : yield* Convex.DeployKey("KeyB", { deployment: b });
          yield* EnvironmentVariables("Env", {
            url: target === "A" ? a.url : b.url,
            token: key.value,
            env,
          });
          return { a, b };
        });

      const { a, b } = yield* stack.deploy(moved("A", { OLD: "a", KEPT: "1" }));
      yield* onDeployment(
        b.url,
        deployments.updateEnvironmentVariables({ changes: [{ name: "OLD", value: "by hand" }] }),
      );

      yield* stack.deploy(moved("B", { KEPT: "1" }));
      expect(yield* live(b.url)).toEqual({ KEPT: "1", OLD: "by hand" });
      expect(yield* live(a.url)).toEqual({ KEPT: "1", OLD: "a" });

      yield* stack.destroy();
      expect(yield* projectsNamed(name)).toEqual([]);
    }),
  options,
);

test.provider(
  "a move to a deployment made by the same deploy leaves the variables it started with",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-move-new");
      const moved = (target: "A" | "B", env: Record<string, string>) =>
        Effect.gen(function* () {
          const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
          const a = yield* Convex.Deployment("A", { project, type: "dev" });
          const deployment =
            target === "A" ? a : yield* Convex.Deployment("B", { project, type: "dev" });
          const key = yield* Convex.DeployKey(`Key${target}`, { deployment });
          yield* EnvironmentVariables("Env", { url: deployment.url, token: key.value, env });
          return deployment;
        });

      const a = yield* stack.deploy(moved("A", { OLD: "a", KEPT: "1" }));
      // A new dev deployment starts with the project's defaults.
      yield* management.updateDefaultEnvironmentVariables({
        projectId: a.projectId,
        changes: [{ name: "OLD", deploymentType: "dev", value: "default" }],
      });

      const b = yield* stack.deploy(moved("B", { KEPT: "1" }));
      expect(yield* live(b.url)).toEqual({ KEPT: "1", OLD: "default" });

      yield* stack.destroy();
      expect(yield* projectsNamed(name)).toEqual([]);
    }),
  options,
);

test.provider(
  "state saved before the target was recorded still removes its variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-no-target");
      const { deployment } = yield* stack.deploy(app(name, { A: "1", B: "2" }));

      yield* Effect.gen(function* () {
        const state = yield* yield* State;
        const address = { stack: stack.name, stage: stack.stage, fqn: "Env" };
        const stored = yield* state.get(address);
        if (!stored || isActionState(stored) || !("attr" in stored) || !stored.attr) {
          return yield* Effect.die(new Error("Expected a variables row with attributes"));
        }
        const { url: _, ...attr } = stored.attr;
        yield* state.set({ ...address, value: { ...stored, attr } });
      }).pipe(Effect.provide(stack.state));

      yield* stack.deploy(app(name, { A: "1" }));
      expect(yield* live(deployment.url)).toEqual({ A: "1" });

      yield* stack.destroy();
      expect(yield* projectsNamed(name)).toEqual([]);
    }),
  options,
);

test.provider(
  "redeploy with no change plans nothing",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-noop");
      yield* stack.deploy(app(name, { A: "1", SECRET: Redacted.make("hidden") }));
      const plan = yield* stack.plan(app(name, { A: "1", SECRET: Redacted.make("hidden") }));
      expect(row(plan)?.action).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "Redacted value stays out of plan output",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-redacted");
      const value = "a-value-that-must-not-appear";
      yield* stack.deploy(app(name, { SECRET: Redacted.make(value) }));
      const plan = yield* stack.plan(app(name, { SECRET: Redacted.make(`${value}-changed`) }));
      expect(row(plan)?.action).toBe("update");
      expect(JSON.stringify(plan)).not.toContain(value);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "delete tolerates a deployment that is already gone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-gone");
      const { deployment } = yield* stack.deploy(app(name, { A: "1" }));
      yield* management.deleteDeployment({ deploymentName: deployment.deploymentName });

      const destroyed = yield* stack.destroy().pipe(Effect.result);
      expect(Result.isSuccess(destroyed)).toBe(true);
    }),
  options,
);

test.provider(
  "removing variables falls back to the team token when the key is revoked",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("env-revoked");
      const { deployment, key } = yield* stack.deploy(app(name, { A: "1" }));
      yield* management.deleteDeployKey({
        deploymentName: deployment.deploymentName,
        id: key.name,
      });

      // The deployment takes up to half a minute to notice a revoked key.
      const rejected = yield* variables(deployment.url, key.value).pipe(
        Effect.as(false),
        Effect.catchTag("Unauthorized", () => Effect.succeed(true)),
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (done) => done,
          times: 30,
        }),
      );
      expect(rejected).toBe(true);

      yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
          yield* Convex.Deployment("Deployment", { project, type: "preview" });
        }),
      );
      const left = yield* onDeployment(deployment.url, deployments.listEnvironmentVariables({}));
      expect(left.environmentVariables).toEqual({});

      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "envChanges sets, deletes managed names, and leaves the rest",
  () =>
    Effect.sync(() => {
      expect(envChanges({ A: "1" }, { A: "2" }, ["A"])).toEqual([{ name: "A", value: "2" }]);
      expect(envChanges({}, { A: "1" }, [])).toEqual([{ name: "A", value: "1" }]);
      expect(envChanges({ A: "1", B: "2" }, { A: "1" }, ["A", "B"])).toEqual([
        { name: "B", value: null },
      ]);
      expect(envChanges({ HAND: "x" }, {}, [])).toEqual([]);
      expect(envChanges({ A: "1" }, { A: "1" }, ["A"])).toEqual([]);
      expect(envChanges({}, {}, ["A"])).toEqual([]);
    }),
  { tags: ["unit", "provider:convex", "local"] },
);

test.provider(
  "envHash ignores order and depends on values and key",
  () =>
    Effect.sync(() => {
      expect(envHash({ A: "1", B: "2" }, "key")).toBe(envHash({ B: "2", A: "1" }, "key"));
      expect(envHash({ A: "1" }, "key")).not.toBe(envHash({ A: "2" }, "key"));
      expect(envHash({ A: "1" }, "key")).not.toBe(envHash({ A: "1" }, "other"));
      expect(envHash({ AB: "C" }, "key")).not.toBe(envHash({ A: "BC" }, "key"));
    }),
  { tags: ["unit", "provider:convex", "local"] },
);
