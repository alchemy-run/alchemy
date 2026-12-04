import * as AWS from "@alchemy.run/aws";
import { AgenticAccountSetup } from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

const setupStatus = workspaces.getAgenticAccountSetup({}).pipe(
  Effect.map((r) => r.AgenticAccountSetup.Status),
  inRegion,
);

describe(
  "AWS.WorkSpaces.AgenticAccountSetup",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "sets the account up, plans nothing after, and leaves it set up on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = Effect.gen(function* () {
            const setup = yield* AgenticAccountSetup("Setup", { region });
            return { status: setup.status, region: setup.region };
          });
          const deployed = yield* stack.deploy(program);
          expect(deployed).toEqual({ status: "READY", region });

          // Out-of-band verification via distilled.
          expect(yield* setupStatus).toEqual("READY");

          // An unchanged program plans nothing.
          expect((yield* stack.plan(program)).resources.Setup).toMatchObject({ action: "noop" });

          // AWS has no operation that undoes setup: destroy only forgets it.
          yield* stack.destroy();
          expect(yield* setupStatus).toEqual("READY");
        }),
      { timeout: 240_000 },
    );
  },
);
