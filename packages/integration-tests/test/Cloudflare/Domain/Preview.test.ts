import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import { call, eventually, roundTrip, waitForPlatform } from "./fixtures/counter-client.ts";
import Preview, { ParentStack } from "./fixtures/preview-worker.ts";
import Worker from "./fixtures/unrestricted-worker.ts";

const testOptions = {
  providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
};
const { test } = Test.make(testOptions);

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const parents = Core.scratchStack(testOptions, "DomainPreviewParent", import.meta.url);

test.provider(
  "a model in a Preview of another stack's Worker declares no Workflow, and runs on its own objects from its first calls",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* parents.destroy();
      const parent = yield* parents.deploy(Worker);
      const program = Effect.provideService(Preview, ParentStack, parents.name);
      const plan = yield* stack.plan(program);
      expect(Object.keys(plan.resources)).toEqual(["DomainCounterPreview"]);

      const preview = yield* stack.deploy(program);
      yield* waitForPlatform(preview.url!, "unrestricted");
      const racing = Array.from({ length: 10 }, (_, index) => `race-${index}`);
      yield* Effect.forEach(racing, (id) => call(`${preview.url}/increment/${id}`), {
        concurrency: "unbounded",
      });
      yield* Effect.forEach(
        racing,
        (id) =>
          Effect.andThen(
            eventually(`${preview.url}/total/${id}`, { total: 2 }, 180),
            eventually(`${preview.url}/echo/${id}`, { total: 2 }, 180),
          ),
        { concurrency: "unbounded" },
      );
      yield* roundTrip(preview.url!);
      expect(yield* call(`${parent.url}/state/c-1`)).toEqual({ total: 0 });
      yield* roundTrip(parent.url!);
    }).pipe(
      Effect.ensuring(Effect.ignore(Effect.andThen(stack.destroy(), parents.destroy()))),
      logLevel,
    ),
  { timeout: 600_000, tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
);
