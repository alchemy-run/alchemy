import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Adder, AdderLive, AddLive, Fast, FastLlama } from "../../AI/fixtures/Processes.ts";

const Harness = HarnessLive.pipe(Layer.provide(DurableObjectStorage()));
const Calculator = AICloudflare.DurableObjectSessions(
  AdderLive.pipe(
    Layer.provide(
      Layer.mergeAll(Harness, AI.DefaultModel(Fast).pipe(Layer.provideMerge(FastLlama)), AddLive),
    ),
  ),
);

class Observer extends Cloudflare.DurableObject<Observer>()(
  "Observer",
  Effect.gen(function* () {
    const { storage } = yield* Cloudflare.DurableObjectState;
    return Effect.succeed({
      attempts: () => storage.get<number>("attempts").pipe(Effect.map((n) => n ?? 0)),
      record: Effect.fn(function* (instance: string) {
        if ((yield* storage.get<string>("instance")) === instance)
          return yield* Effect.die("A retry did not recreate the object");
        yield* storage.put("instance", instance);
        const n = (yield* storage.get<number>("attempts")) ?? 0;
        yield* storage.put("attempts", n + 1);
        return n + 1;
      }),
    });
  }),
) {}

class Reset extends AI.Model<Reset>()("reset") {}
class Job extends AI.Process<Job>()("Job", {}) {}
const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});
const ResetLive = Layer.unwrap(
  Effect.gen(function* () {
    const observers = yield* Observer;
    const instance = SecureRandom.uuidV4Unsafe();
    const state = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
    return Reset.layer(
      Layer.effect(
        LanguageModel.LanguageModel,
        Effect.gen(function* () {
          const context = yield* Effect.context<RuntimeContext>();
          return yield* LanguageModel.make({
            generateText: () => Effect.die("Expected streaming"),
            streamText: () =>
              Stream.unwrap(
                Effect.gen(function* () {
                  if (state._tag === "None") return yield* Effect.die("Expected a Durable Object");
                  if ((yield* observers.getByName("attempts").record(instance)) === 1) {
                    yield* Effect.sleep("300 millis");
                    yield* state.value.abort("Evict during dispatch");
                    return yield* Effect.never;
                  }
                  return Stream.make<Array<Response.StreamPartEncoded>>(
                    { type: "text-start", id: "a" },
                    { type: "text-delta", id: "a", delta: "resumed" },
                    { type: "text-end", id: "a" },
                    { type: "finish", reason: "stop", usage },
                  );
                }).pipe(Effect.provideContext(context), Effect.orDie),
              ),
          });
        }),
      ),
    );
  }),
);
const Jobs = AICloudflare.DurableObjectSessions(
  Job.toLayer({ description: "Test recovery." })`Answer the request.`.pipe(
    Layer.provide(
      Layer.mergeAll(Harness, AI.DefaultModel(Reset).pipe(Layer.provideMerge(ResetLive))),
    ),
  ),
);

export default class Worker extends Cloudflare.Worker<Worker>()(
  "NanocodeApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const adder = yield* Adder;
    const job = yield* Job;
    const observers = yield* Observer;
    return {
      fetch: Effect.gen(function* () {
        const path = new URL((yield* HttpServerRequest).url, "http://local").pathname;
        if (path === "/attempts")
          return yield* HttpServerResponse.json(yield* observers.getByName("attempts").attempts());
        if (path === "/send") {
          yield* job.get("recovery").send("resume this", { requestId: "once" });
          return HttpServerResponse.text("accepted");
        }
        if (path === "/result")
          return yield* HttpServerResponse.json((yield* job.get("recovery").history()).items);
        const session = adder.get("total");
        yield* session.prompt('Use add with JSON arguments {"a":2,"b":3}.', {
          requestId: "initial",
        });
        return yield* HttpServerResponse.json((yield* session.history()).items);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Calculator, Jobs))),
) {}
