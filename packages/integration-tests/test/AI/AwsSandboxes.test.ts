import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import AwsSandboxesFunctionLive, {
  AwsSandboxesFunction,
  RefusedFunction,
  RefusedFunctionLive,
} from "./fixtures/aws-sandboxes/handler";
import { conformance, refuses } from "./workspaces/conformance.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "AwsSandboxes");
const refusedStack = Core.scratchStack(testOptions, "AwsSandboxesRefused");

let baseUrl: string;

// A sandbox is a session of the runtime, not a resource of the stack: the
// key is the same on every run, and the suite removes it first and last.
const key = "suite";

const call = Effect.fn(function* (path: string) {
  const response = yield* HttpClient.get(`${baseUrl}/${path}?key=${key}`);
  const body = yield* response.text;
  if (response.status !== 200) return yield* Effect.fail(new Error(`${response.status} ${body}`));
  return JSON.parse(body) as Record<string, unknown>;
});

describe.skipIf(!!process.env.FAST).sequential(
  "AI.Sandboxes on AgentCore Runtime",
  {
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:lambda", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const fn = yield* AwsSandboxesFunction;
            return { functionUrl: fn.functionUrl };
          }).pipe(Effect.provide(AwsSandboxesFunctionLive)),
        );
        baseUrl = functionUrl!.replace(/\/+$/, "");
        yield* call("ping").pipe(
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 20 }),
        );
        yield* call("remove");
      }),
      { timeout: 900_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(
      Effect.andThen(refusedStack.destroy(), sharedStack.destroy()),
      { timeout: 600_000 },
    );

    test(
      "a sandbox runs commands and keeps files from one call to the next",
      Effect.gen(function* () {
        const files = yield* call("files");
        expect(files).toEqual({
          text: "héllo\nwörld\n",
          lines: "2 notes/hello.txt",
          // The environment and the directory a command names are the ones it runs with.
          env: ["it's set", "/tmp"],
          failed: 7,
        });
        // A later request reaches the same sandbox.
        expect(yield* call("exists")).toEqual({ exists: true });
        yield* call("remove");
      }),
      { timeout: 180_000 },
    );

    test(
      "a started command's output is followed until it is killed",
      Effect.gen(function* () {
        const { output } = yield* call("start");
        // Both streams, in whatever order they arrived, and nothing after the kill.
        expect([...(output as ReadonlyArray<string>)].sort()).toEqual([
          "stderr:oops",
          "stdout:started",
        ]);
      }),
      { timeout: 180_000 },
    );

    // AgentCore session storage, mounted on the runtime the sandboxes are sessions of.
    conformance({
      test,
      url: Effect.sync(() => baseUrl),
      lasting: true,
      tags: ["live"],
      timeout: 240_000,
    });

    refuses({
      test,
      pairing: "a bucket workspace on a Lambda Function",
      deploy: refusedStack.deploy(
        Effect.gen(function* () {
          const fn = yield* RefusedFunction;
          return { functionUrl: fn.functionUrl };
        }).pipe(Effect.provide(RefusedFunctionLive)),
      ),
      message: "bucket mounts are supported on AWS.BedrockAgentCore.Runtime",
      tags: ["live"],
      timeout: 240_000,
    });
  },
);
