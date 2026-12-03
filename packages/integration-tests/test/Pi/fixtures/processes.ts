/**
 * Two processes on Pi, each session an Effect Cluster entity, played by a
 * scripted model that needs no network: its reply lists every user message
 * of the conversation it was sent, so a reply shows what the harness kept.
 *
 * - `Recorder` keeps its conversations in the storage the host's suite gives it.
 * - `Forgetful` keeps them with `Pi.MemoryStorage`, in the runner's memory: the control.
 *
 * Routes:
 * - `/ready` answers once the front serves
 * - `/ask/:process/:key?text=t` asks a session and waits for its answer
 * - `/send/:process/:key?text=t` sends a session a message and returns
 * - `/session/:process/:key` reads where a session stands and its transcript
 */
import * as AI from "@alchemy.run/ai";
import * as Pi from "@alchemy.run/pi";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** A message the model takes this long to answer, so a runner can stop mid-turn. */
export const SLOW = "slow";
export const SLOW_MILLIS = 60_000;

export class Scripted extends AI.Model<Scripted>()("scripted") {}

/** Replies `heard: [...]` with the text of every user message it was sent, in order. */
const ScriptedLanguageModel = Layer.effect(
  LanguageModel.LanguageModel,
  LanguageModel.make({
    generateText: () => Effect.die(new Error("Pi streams")),
    streamText: (options) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const heard: Array<string> = [];
          for (const message of options.prompt.content) {
            if (message.role !== "user") continue;
            for (const part of message.content) if (part.type === "text") heard.push(part.text);
          }
          if (heard.at(-1) === SLOW) yield* Effect.sleep(SLOW_MILLIS);
          const text = `heard: ${JSON.stringify(heard)}`;
          return Stream.make<Array<Response.StreamPartEncoded>>(
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: text },
            { type: "text-end", id: "t" },
            {
              type: "finish",
              reason: "stop",
              usage: {
                inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 1, text: 1, reasoning: undefined },
              },
            },
          );
        }),
      ),
  }),
);

export const ScriptedLive = Scripted.layer(ScriptedLanguageModel);

export class Recorder extends AI.Process<Recorder>()("Recorder", {}) {}
export class Forgetful extends AI.Process<Forgetful>()("Forgetful", {}) {}

const RecorderPrompted = Recorder.toLayer({ description: "Say what you heard." })`
  Say what you heard.
`;
const ForgetfulPrompted = Forgetful.toLayer({ description: "Say what you heard." })`
  Say what you heard.
`;

const ModelLive = AI.DefaultModel(Scripted).pipe(Layer.provideMerge(ScriptedLive));

/** Each process on a harness of its own: the Recorder on `storage`, the Forgetful in memory. */
export const processesLive = (storage: Layer.Layer<Pi.Storage>) =>
  Layer.mergeAll(
    RecorderPrompted.pipe(
      Layer.provide(ModelLive),
      Layer.provide(Layer.fresh(Pi.HarnessLive)),
      Layer.provide(storage),
    ),
    ForgetfulPrompted.pipe(
      Layer.provide(ModelLive),
      Layer.provide(Layer.fresh(Pi.HarnessLive)),
      Layer.provide(Pi.MemoryStorage),
    ),
  );

/** The routes, over whichever host runs the sessions. */
export const app = Effect.gen(function* () {
  const processes: Record<string, AI.ProcessClient<any>> = {
    Recorder: yield* Recorder,
    Forgetful: yield* Forgetful,
  };
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://front");
    const [, action, name, key] = url.pathname.split("/");
    if (action === "ready") return yield* HttpServerResponse.json({ ready: true });
    const process = processes[name ?? ""];
    if (process === undefined || key === undefined) {
      return HttpServerResponse.text("not found", { status: 404 });
    }
    const session = process.get(decodeURIComponent(key));
    const text = url.searchParams.get("text") ?? "";
    switch (action) {
      case "ask": {
        const reply = yield* session.prompt(text, { requestId: text });
        return yield* HttpServerResponse.json({ answer: reply.text });
      }
      case "send":
        yield* session.send(text, { requestId: text });
        return yield* HttpServerResponse.json({ sent: true });
      case "session": {
        const { status, queued } = yield* session.status;
        const page = yield* session.history({ take: 100 });
        return yield* HttpServerResponse.json({ status, queued, items: page.items });
      }
      default:
        return HttpServerResponse.text("not found", { status: 404 });
    }
  }).pipe(
    // Answer with the failure, so a case can say what went wrong.
    Effect.catchCause((cause) =>
      Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
    ),
  );
});
