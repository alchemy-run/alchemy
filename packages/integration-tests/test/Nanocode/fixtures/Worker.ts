import * as AI from "@alchemy.run/ai";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Adder, AdderLive, AddLive, Fast, FastLlama } from "../../AI/fixtures/Processes.ts";

class Calculator extends Cloudflare.DurableObject<Calculator>()(
  "NanocodeCalculator",
  Effect.gen(function* () {
    const adder = yield* Adder;
    return Effect.succeed({
      calculate: Effect.fn(function* () {
        const session = adder.get("total");
        yield* session.prompt('Use add with JSON arguments {"a":2,"b":3}.', {
          requestId: "initial",
        });
        return (yield* session.history()).items;
      }, Effect.orDie),
    });
  }).pipe(
    Effect.provide(
      AdderLive.pipe(
        Layer.provide(Layer.mergeAll(HarnessLive, AI.DefaultModel(Fast), AddLive)),
        Layer.provide(Layer.mergeAll(DurableObjectStorage(), FastLlama)),
      ),
    ),
  ),
) {}

export default class Worker extends Cloudflare.Worker<Worker>()(
  "NanocodeApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const calculators = yield* Calculator;
    return {
      fetch: Effect.gen(function* () {
        const entries = yield* calculators.getByName("main").calculate();
        return yield* HttpServerResponse.json(entries);
      }),
    };
  }),
) {}
