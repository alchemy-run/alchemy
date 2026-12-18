import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create and delete a Braintrust IngestKey",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("ingest-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.IngestKey("Key", {
            project_id: project.id,
            name: "test-ingest-key",
          });
        }),
      );
      expect(created.id).toBeTruthy();
      expect(Redacted.value(created.url)).toBeTruthy();

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:ingest-key", "live"],
    timeout: 90_000,
  },
);
