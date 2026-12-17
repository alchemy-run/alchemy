import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { currentSession, harness, HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, Response } from "effect/ai";
import { SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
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
      write: Effect.fn(function* (key: string) {
        const writes = (yield* storage.get<number>("writes")) ?? 0;
        yield* storage.put("writes", writes + 1);
        yield* storage.put(key, "receipt-" + (writes + 1));
      }),
      receipt: (key: string) => storage.get<string>(key),
      writes: () => storage.get<number>("writes"),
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

class Save extends AI.Tool<Save>()("save", {
  description: "Save a record.",
  parameters: Schema.Struct({}),
  success: Schema.String,
}) {}
const SaveLive = Layer.unwrap(
  Effect.gen(function* () {
    const observers = yield* Observer;
    const state = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
    return Save.make(
      Effect.fn(function* () {
        const { id } = yield* currentSession;
        const { callId } = yield* AI.ToolCall;
        yield* observers
          .getByName("ledger")
          .write(id + "/" + callId)
          .pipe(Effect.orDie);
        if (state._tag === "None") return yield* Effect.die("Expected a Durable Object");
        yield* state.value.abort("Evict after external write");
        return yield* Effect.never;
      }),
    );
  }),
);
const Recovery = Layer.unwrap(
  Effect.gen(function* () {
    const observers = yield* Observer;

    return harness({
      recover: (_name, _signal, context) =>
        observers.getByName("ledger").receipt(context.session_id + "/" + context.call_id),
    }).pipe(Layer.provide(DurableObjectStorage()));
  }),
);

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
            streamText: ({ prompt }) =>
              Stream.unwrap(
                Effect.gen(function* () {
                  if (state._tag === "None") return yield* Effect.die("Expected a Durable Object");
                  const result = prompt.content
                    .flatMap((m) => (m.role === "tool" ? m.content : []))
                    .find((p) => p.type === "tool-result");
                  if (!result && JSON.stringify(prompt.content).includes("write-once"))
                    return Stream.make<Array<Response.StreamPartEncoded>>(
                      { type: "tool-call", name: "save", params: {}, id: "toolu_save" },
                      { type: "finish", reason: "tool-calls", usage },
                    );
                  if (!result && (yield* observers.getByName("attempts").record(instance)) === 1) {
                    yield* Effect.sleep("300 millis");
                    yield* state.value.abort("Evict during dispatch");
                    return yield* Effect.never;
                  }
                  return Stream.make<Array<Response.StreamPartEncoded>>(
                    { type: "text-start", id: "a" },
                    {
                      type: "text-delta",
                      id: "a",
                      delta: result ? String(result.result) : "resumed",
                    },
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
  Job.toLayer({ description: "Test recovery." })`Answer the request with ${Save}.`.pipe(
    Layer.provide(
      Layer.mergeAll(
        Recovery,
        SaveLive,
        AI.DefaultModel(Reset).pipe(Layer.provideMerge(ResetLive)),
      ),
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
        if (path === "/write") {
          yield* job.get("writer").send("write-once", { requestId: "initial" });
          return HttpServerResponse.text("accepted");
        }
        if (path === "/receipt")
          return yield* HttpServerResponse.json({
            writes: yield* observers.getByName("ledger").writes(),
            items: (yield* job.get("writer").history()).items,
          });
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
