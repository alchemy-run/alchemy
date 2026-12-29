/**
 * A session whose model answers from code, slowly: it writes half an answer,
 * pauses, calls a tool that takes a while, then answers. Nothing here needs a
 * provider's credentials, so what a front end can see of a turn while it runs
 * is all that a case reads.
 *
 * Told `Refuse.`, the model fails with an error that is not tried again;
 * told `Overloaded.`, with one that is, every time. Told `Cut short.` it
 * runs out of the tokens an answer may have, and told `Decline.` it will
 * not answer.
 *
 * - `GET /send/:key?text=&id=` gives the session a message, without waiting
 * - `GET /state/:key` reads where it stands and its transcript, from outside its object
 * - `GET /events/:key` follows its events from outside its object until it is idle again
 * - `GET /socket/:key` serves it over a WebSocket that may `send`
 * - `GET /watch/:key` serves it over a WebSocket that may only read
 * - `GET /tail/:key` serves only its last two items first
 * - `GET /guarded/:key` serves it to pages of one origin
 * - `GET /pack/:key` serves a session of a model whose context is nearly full
 * - `GET /packed/:key` reads where that session stands
 * - `GET /breakpoints/:harness?turns=` has a session on `pi` or `opencode` take
 *   that many turns, and reads what each request to its model asked to be cached
 * - `GET /settings/:harness` has a session on `pi` or `opencode` that was set up
 *   with settings take a turn, and reads the ones that reached its model
 */
import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import { CurrentRoundSettings } from "@alchemy.run/ai/RoundSettings";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import { AiError, LanguageModel, type Prompt, Response, Tool } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

class Slow extends AI.Model<Slow>()("slow") {}

const usage = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

/** How long the model stops in the middle of what it writes. */
const PAUSE = "1500 millis";

const failure = (description: string) =>
  AiError.AiError.make({
    module: "Slow",
    method: "streamText",
    reason: AiError.UnknownError.make({ description }),
  });

/** One answer, ended as the model says it ended. */
const said = (text: string, reason: Response.FinishReason) =>
  parts(
    { type: "text-start", id: "said" },
    { type: "text-delta", id: "said", delta: text },
    { type: "text-end", id: "said" },
    { type: "finish", reason, usage },
  );

const parts = (...parts: Array<Response.StreamPartEncoded>) => Stream.fromIterable(parts);
const pause = Stream.fromEffectDrain(Effect.sleep(PAUSE));

/** Takes a while, so a reader can find it running. */
export class Wait extends AI.Tool<Wait>()("wait", {
  description: "Wait for a number of milliseconds.",
  parameters: Schema.Struct({ millis: Schema.Number }),
  success: Schema.Struct({ waited: Schema.Number, built: Schema.Number }),
}) {}

/**
 * Built again by every instance of a session's object, so `built` says which
 * instance ran the tool: one that woke from hibernation is a later one.
 */
const WaitLive = Layer.unwrap(
  Effect.sync(() => {
    const built = Date.now();
    return Wait.make(
      Effect.fn(function* ({ millis }) {
        yield* Effect.sleep(millis);
        return { waited: millis, built };
      }),
    );
  }),
);

/**
 * The first request of a turn writes `Looking it up.` in two halves and
 * calls `wait`. The request that carries the tool's result writes
 * `It took a while.` in two halves.
 */
const SlowLive = Slow.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () =>
        Effect.succeed([
          { type: "text", text: "It took a while." },
          { type: "finish", reason: "stop", usage },
        ]),
      streamText: (options) => {
        const messages = (options.prompt as { readonly content: ReadonlyArray<{ role: string }> })
          .content;
        const asked = JSON.stringify(messages.at(-1));
        if (asked.includes("Refuse.")) return Stream.fail(failure("The model refused."));
        if (asked.includes("Overloaded.")) return Stream.fail(failure("overloaded"));
        // The model stops short, or will not answer: it says so as it finishes.
        if (asked.includes("Cut short.")) return said("It took", "length");
        if (asked.includes("Decline.")) return said("", "content-filter");
        // The last message is the tool's result once the tool ran.
        return messages.at(-1)?.role === "tool"
          ? parts(
              { type: "text-start", id: "answer" },
              { type: "text-delta", id: "answer", delta: "It took" },
            ).pipe(
              Stream.concat(pause),
              Stream.concat(
                parts(
                  { type: "text-delta", id: "answer", delta: " a while." },
                  { type: "text-end", id: "answer" },
                  { type: "finish", reason: "stop", usage },
                ),
              ),
            )
          : parts(
              { type: "text-start", id: "plan" },
              { type: "text-delta", id: "plan", delta: "Looking" },
            ).pipe(
              Stream.concat(pause),
              Stream.concat(
                parts(
                  { type: "text-delta", id: "plan", delta: " it up." },
                  { type: "text-end", id: "plan" },
                  {
                    type: "tool-call",
                    id: "call-1",
                    name: "wait",
                    params: { millis: 1500 },
                    providerExecuted: false,
                  },
                  { type: "finish", reason: "tool-calls", usage },
                ),
              ),
            );
      },
    }),
  ),
);

/**
 * A model that says every request nearly filled its context, and takes a
 * while to answer. A session on it has to summarize what it holds before it
 * can answer a long message.
 */
class Full extends AI.Model<Full>()("full") {}

const nearlyFull = Response.Usage.make({
  inputTokens: { total: 120_000, uncached: 120_000, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

const FullLive = Full.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () =>
        Effect.succeed([
          { type: "text", text: "Noted." },
          { type: "finish", reason: "stop", usage: nearlyFull },
        ]),
      // The same for an answer and for a summary: text, after a pause. What
      // it is asked to summarize may say it cannot be: an answer's request
      // carries the process's prose, a summary's does not.
      streamText: (options) =>
        JSON.stringify(options.prompt).includes("Unsummarizable") &&
        !JSON.stringify(options.prompt).includes("Reply with only the word noted")
          ? Stream.fail(failure("It cannot be summarized."))
          : pause.pipe(
              Stream.concat(
                parts(
                  { type: "text-start", id: "noted" },
                  { type: "text-delta", id: "noted", delta: "Noted." },
                  { type: "text-end", id: "noted" },
                  { type: "finish", reason: "stop", usage: nearlyFull },
                ),
              ),
            ),
    }),
  ),
);

/** A session whose context fills up. */
export class Packer extends AI.Process<Packer>()("Packer", {}) {}

const PackerLive = Packer.toLayer({ description: "Take notes." })`
  Reply with only the word noted.
`;

const PackerSessions = AICloudflare.DurableObjectSessions(
  PackerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Pi.HarnessLive.pipe(Layer.provide(PiCloudflare.DurableObjectStorage)),
        AI.DefaultModel(Full).pipe(Layer.provideMerge(FullLive)),
      ),
    ),
  ),
);

export class Looker extends AI.Process<Looker>()("Looker", {}) {}

const LookerLive = Looker.toLayer({ description: "Look something up, slowly." })`
  Call ${Wait} once, then say how it went.
`;

const Sessions = AICloudflare.DurableObjectSessions(
  LookerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        Pi.HarnessLive.pipe(Layer.provide(PiCloudflare.DurableObjectStorage)),
        WaitLive,
        AI.DefaultModel(Slow).pipe(Layer.provideMerge(SlowLive)),
      ),
    ),
  ),
);

/** A model whose answer is the prompt it was sent: each message's role, and the breakpoint on it. */
class Mirror extends AI.Model<Mirror>()("mirror") {}

const breakpoints = (prompt: Prompt.Prompt) =>
  prompt.content.map((message) => {
    const parts = typeof message.content === "string" ? [] : message.content;
    const marked = [message, ...parts].find(({ options }) => options.anthropic != null);
    return marked === undefined ? [message.role] : [message.role, marked.options];
  });

const MirrorLive = Mirror.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.succeed([{ type: "finish", reason: "stop", usage }]),
      streamText: ({ prompt }) => said(JSON.stringify(breakpoints(prompt)), "stop"),
    }),
  ),
);

export class Mirrored extends AI.Process<Mirrored>()("Mirrored", {}) {}

const MirroredLive = Mirrored.toLayer({ description: "Say what it was sent." })`
  Say what you were sent.
`.pipe(Layer.provide(AI.DefaultModel(Mirror).pipe(Layer.provideMerge(MirrorLive))));

/** One session's turns, in its own object: the answers it gave. */
const mirrored = Effect.gen(function* () {
  const process = yield* Mirrored;
  return Effect.succeed({
    turns: Effect.fn(function* (count: number) {
      const session = process.get("mirrored");
      return yield* Effect.forEach(Array.from({ length: count }), (_, turn) =>
        session
          .prompt(`Turn ${turn}.`, { requestId: `turn-${turn}` })
          .pipe(Effect.map((reply) => reply.text)),
      ).pipe(Effect.orDie);
    }),
  });
});

class PiMirror extends Cloudflare.DurableObject<PiMirror>()(
  "PiMirror",
  mirrored.pipe(
    Effect.provide(
      MirroredLive.pipe(
        Layer.provide(Pi.HarnessLive),
        Layer.provide(PiCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

class OpenCodeMirror extends Cloudflare.DurableObject<OpenCodeMirror>()(
  "OpenCodeMirror",
  mirrored.pipe(
    Effect.provide(
      MirroredLive.pipe(
        Layer.provide(OpenCode.HarnessLive),
        Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
      ),
    ),
  ),
) {}

/** A model whose answer is how it was asked to answer. */
class Settled extends AI.Model<Settled>()("settled") {}

const SettledLive = Settled.layer(
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.succeed([{ type: "finish", reason: "stop", usage }]),
      streamText: ({ toolChoice, prompt, tools }) =>
        Stream.unwrap(
          Effect.map(CurrentRoundSettings, (settings) =>
            said(
              JSON.stringify({
                ...settings,
                toolChoice,
                strict: tools.some((tool) => Tool.getStrictMode(tool) !== false),
                last: prompt.content.at(-1)?.role,
              }),
              "stop",
            ),
          ),
        ),
    }),
  ),
  { maxTokens: 20_000 },
);

class PiSettled extends Cloudflare.DurableObject<PiSettled>()(
  "PiSettled",
  Effect.gen(function* () {
    const harness = yield* Pi.Harness({ models: [Settled], tools: [Wait] });
    return Effect.succeed({
      ask: Effect.fn(function* () {
        const conversation = yield* harness.createConversation({
          name: "settled",
          thinkingLevel: "high",
        });
        const { wait } = yield* conversation.submit({ type: "input", content: "How?" });
        yield* wait;
        const { messages } = yield* conversation.context;
        const answer = messages.findLast(({ role }) => role === "assistant");
        return (answer?.content as ReadonlyArray<{ readonly text: string }>)[0]!.text;
      }, Effect.orDie),
    });
  }).pipe(Effect.provide(Layer.mergeAll(SettledLive, WaitLive, PiCloudflare.DurableObjectStorage))),
) {}

class OpenCodeSettled extends Cloudflare.DurableObject<OpenCodeSettled>()(
  "OpenCodeSettled",
  Effect.gen(function* () {
    const harness = yield* OpenCode.Harness({
      models: [Settled],
      tools: [Wait],
      config: { agent: { limited: { mode: "primary", steps: 1 } } },
    });
    return Effect.succeed({
      ask: Effect.fn(function* (agent: string) {
        return (yield* harness.session(agent).prompt("How?", { agent })).text;
      }, Effect.orDie),
    });
  }).pipe(
    Effect.provide(Layer.mergeAll(SettledLive, WaitLive, OpenCodeCloudflare.DurableObjectStorage)),
  ),
) {}

export default class LiveWorker extends Cloudflare.Worker<LiveWorker>()(
  "LiveWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const looker = yield* Looker;
    const packer = yield* Packer;
    const piSettled = yield* PiSettled;
    const openCodeSettled = yield* OpenCodeSettled;
    const mirrors = { pi: yield* PiMirror, opencode: yield* OpenCodeMirror };
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, action, key = ""] = new URL(request.url, "http://live").pathname.split("/");
        // `/pack/:key` serves a session whose context fills up.
        if (action === "pack") return yield* packer.get(key).serve(request, { allow: ["send"] });
        if (action === "packed")
          return yield* HttpServerResponse.json(yield* packer.get(key).status);
        if (action === "breakpoints") {
          const turns = Number(new URL(request.url, "http://live").searchParams.get("turns"));
          const mirror = mirrors[key === "opencode" ? "opencode" : "pi"].getByName("mirror");
          return yield* HttpServerResponse.json(yield* mirror.turns(turns));
        }
        if (action === "settings") {
          return HttpServerResponse.text(
            // The model's answer, which is JSON.
            key === "pi"
              ? yield* piSettled.getByName("settled").ask()
              : yield* openCodeSettled.getByName("settled").ask(key),
          );
        }
        const session = looker.get(key);
        switch (action) {
          case "ready":
            return yield* HttpServerResponse.json({ ready: true });
          case "send": {
            const query = new URL(request.url, "http://live").searchParams;
            yield* session.send(query.get("text") ?? "Look it up.", {
              requestId: query.get("id") ?? "first",
            });
            return yield* HttpServerResponse.json({ sent: true });
          }
          case "state":
            return yield* HttpServerResponse.json({
              state: yield* session.status,
              items: (yield* session.history({ take: 100 })).items,
            });
          case "events": {
            let worked = false;
            const events = yield* session.events().pipe(
              Stream.takeUntil((event) => {
                if (event.type !== "status") return false;
                if (event.status === "working") worked = true;
                return worked && event.status === "idle";
              }),
              Stream.runCollect,
            );
            return yield* HttpServerResponse.json(Array.from(events));
          }
          case "socket":
            return yield* session.serve(request, { allow: ["send"] });
          case "watch":
            return yield* session.serve(request);
          case "tail":
            return yield* session.serve(request, { tail: 2 });
          case "guarded":
            return yield* session.serve(request, {
              allow: ["send"],
              origins: ["https://app.example.com"],
            });
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        // Answer with the failure, so a case can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Sessions, PackerSessions))),
) {}
