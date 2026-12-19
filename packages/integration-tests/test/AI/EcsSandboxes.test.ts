import * as AWS from "@alchemy.run/aws";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import EcsSandboxesFunctionLive, { EcsSandboxesFunction } from "./fixtures/ecs-sandboxes/handler";
import { conformance } from "./workspaces/conformance.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "EcsSandboxes");

let baseUrl: string;

describe.skipIf(!!process.env.FAST).sequential(
  "AI.Sandboxes on Amazon ECS, with workspaces on EFS",
  {
    tags: [
      "provider:aws",
      "provider:aws:ecs",
      "provider:aws:efs",
      "provider:aws:ec2",
      "provider:aws:lambda",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const fn = yield* EcsSandboxesFunction;
            return { functionUrl: fn.functionUrl };
          }).pipe(Effect.provide(EcsSandboxesFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        yield* HttpClient.get(`${baseUrl}/ping`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error(`${response.status}`)),
          ),
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 30 }),
        );
      }),
      { timeout: 1_500_000 },
    );

    // Deleting the host waits for Lambda to release its network interface in
    // the capacity's subnets, which has taken 20 minutes.
    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 2_700_000 });

    // A suspended sandbox's task is stopped: the next open starts another,
    // which waits for ECS to place it.
    conformance({
      test,
      url: Effect.sync(() => baseUrl),
      lasting: true,
      tags: ["live"],
      timeout: 600_000,
    });
  },
);
