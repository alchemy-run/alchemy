import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { expectUrlContains } from "../Utils/Http.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const TARGET_STAGE = `${process.env.ALCHEMY_TEST_STAGE ?? `test_${process.env.USER ?? "ci"}`}_ref_target`;

const targetScript = `import { WorkerEntrypoint } from "cloudflare:workers";
export class Api extends WorkerEntrypoint {
  async greet(name) {
    return "hello " + name + " from deployed ref target";
  }
}
export default {
  async fetch() {
    return new Response("ref target up");
  },
};`;

// Both stacks share one store, so the caller's ref resolves the target's row.
const state = Alchemy.localState();

// The target is really deployed, at a stage this dev run doesn't run.
const TargetStack = Alchemy.Stack(
  "WorkerRefDevTarget",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    const target = yield* Cloudflare.Worker("ref-dev-target", { script: targetScript }).pipe(
      Alchemy.remote(),
    );
    return { workerName: target.workerName.as<string>() };
  }),
);

const CallerStack = Alchemy.Stack(
  "WorkerRefDevCaller",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    const target = yield* Cloudflare.Worker.ref("ref-dev-target", {
      stack: "WorkerRefDevTarget",
      stage: TARGET_STAGE,
    });
    const caller = yield* Cloudflare.Worker("ref-dev-caller", {
      main: pathe.resolve(import.meta.dirname, "fixtures/ref-dev/caller.ts"),
      env: { API: Cloudflare.WorkerEntrypoint(target, "Api") },
    });
    return { url: caller.url.as<string>() };
  }),
);

beforeAll(deploy(TargetStack, { stage: TARGET_STAGE }));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(CallerStack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(TargetStack, { stage: TARGET_STAGE }));

/**
 * Under `alchemy dev` a `Worker.ref` pinned to another stage names a deployed
 * Worker this run never starts, so the dev Worker reaches it through the
 * remote-binding bridge, named entrypoint and RPC included.
 */
test(
  "a dev worker calls a Worker ref pinned to another stage through the remote bridge",
  Effect.gen(function* () {
    const { url } = yield* deploy(CallerStack);

    expect(url).toMatch(/^http:\/\/localhost:\d+$/);
    yield* expectUrlContains(url, "hello alice from deployed ref target", {
      label: "dev ref caller",
    });
  }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local", "live"],
    timeout: 240_000,
  },
);
