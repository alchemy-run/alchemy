import * as AWS from "@alchemy.run/aws";
import { AccountModel, AgenticAccountSetup } from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

// Account setup and its IAM role are one per account, so the suites that
// declare them take turns (the `exclusive` label on each test).

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

const accountModelIds = workspaces.listAccountModels.items({}).pipe(
  Stream.map((model) => model.ModelId),
  Stream.runCollect,
  Effect.map((chunk) => Array.from(chunk)),
  inRegion,
);

// Models no other WorkSpaces suite puts on the list.
const firstModel = "anthropic.claude-opus-4-7";
const secondModel = "anthropic.claude-opus-4-8";

describe(
  "AWS.WorkSpaces.AccountModel",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "adds a model after setup, replaces it on a new model ID, and removes it",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (modelId: string) =>
            Effect.gen(function* () {
              const setup = yield* AgenticAccountSetup("Setup", { region });
              const model = yield* AccountModel("Model", { modelId, region: setup.region });
              return { modelId: model.modelId, modelName: model.modelName };
            });

          const first = program(firstModel);
          const created = yield* stack.deploy(first);
          expect(created).toEqual({ modelId: firstModel, modelName: "Claude Opus 4.7" });

          // Out-of-band verification via distilled.
          expect(yield* accountModelIds).toContain(firstModel);

          // An unchanged program plans nothing.
          expect((yield* stack.plan(first)).resources.Model).toMatchObject({ action: "noop" });

          // A list entry has nothing to update: a new model ID replaces it.
          const second = program(secondModel);
          expect((yield* stack.plan(second)).resources.Model).toMatchObject({ action: "replace" });
          const replaced = yield* stack.deploy(second);
          expect(replaced.modelId).toEqual(secondModel);
          const afterReplace = yield* accountModelIds;
          expect(afterReplace).toContain(secondModel);
          expect(afterReplace).not.toContain(firstModel);

          yield* stack.destroy();
          expect(yield* accountModelIds).not.toContain(secondModel);
        }),
      { timeout: 240_000, exclusive: "aws:workspaces-agentic-setup" },
    );
  },
);
