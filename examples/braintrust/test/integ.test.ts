import { expect } from "bun:test";
import * as Braintrust from "@alchemy.run/braintrust";
import * as Test from "@alchemy.run/test/Bun";
import * as Projects from "@distilled.cloud/braintrust/projects";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Braintrust.providers(),
  state: Alchemy.localState(),
  profile: process.env.ALCHEMY_PROFILE ?? "testing",
});

const stack = beforeAll(deploy(Stack), { timeout: 120_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 120_000 });

test(
  "deploys project, dataset, prompt, and project score",
  Effect.gen(function* () {
    const out = yield* stack;
    expect(out.projectId).toBeTruthy();
    expect(out.datasetId).toBeTruthy();
    expect(out.promptId).toBeTruthy();
    expect(out.scoreId).toBeTruthy();

    const project = yield* Projects.getProjectByProjectId({ project_id: out.projectId }).pipe(
      Effect.provide(Braintrust.providers()),
    );
    expect(project.id).toBe(out.projectId);
  }),
  { timeout: 60_000 },
);
