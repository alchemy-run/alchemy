import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as EnvVars from "@distilled.cloud/braintrust/env_vars";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust EnvVar",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("envvar-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.EnvVar("Var", {
            object_type: "project",
            object_id: project.id,
            name: "ALCHEMY_TEST_VAR",
            value: Redacted.make("initial-secret"),
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* EnvVars.getEnvVarByEnvVarId({ env_var_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.EnvVar("Var", {
            object_type: "project",
            object_id: project.id,
            name: "ALCHEMY_TEST_VAR",
            value: Redacted.make("updated-secret"),
          });
        }),
      );
      expect(updated.id).toBe(created.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:env-var", "live"],
    timeout: 90_000,
  },
);
