/**
 * A session on Pi and on OpenCode on whichever model `Answering` is backed
 * with: each cloud's Worker beside this file serves the same ones.
 *
 * `POST /<harness>/<model>/<key>` gives a session two messages, each of which
 * it has to answer with a tool, and reads its answers and what each round of
 * its model read from the prompt cache.
 */
import * as AI from "@alchemy.run/ai";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, type Response } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AddLive, Add } from "../Processes.ts";

export class Answering extends AI.Model<Answering>()("answering") {}

/** Input tokens of a round on the model: all of them, and those read from the cache. */
export interface Round {
  readonly total: number;
  readonly cacheRead: number;
}

/** The rounds of every session of this object, in order. */
const rounds: Array<Round> = [];

/** `method`, with what each round it streams used written down. */
const counting = <Method>(method: Method): Method =>
  ((options: object) =>
    (method as (options: object) => Stream.Stream<Response.AnyPart, unknown>)(options).pipe(
      Stream.tap((part) =>
        Effect.sync(() => {
          if (part.type !== "finish") return;
          const { total = 0, cacheRead = 0 } = (part as Response.FinishPart).usage.inputTokens;
          rounds.push({ total, cacheRead });
        }),
      ),
    )) as Method;

/** The same model, with what each round used written down. */
class Counted extends AI.Model<Counted>()("counted") {}

const CountedLive = Layer.unwrap(
  Effect.gen(function* () {
    const { languageModel } = yield* Answering;
    const counted = Layer.effect(
      LanguageModel.LanguageModel,
      Effect.map(LanguageModel.LanguageModel, (service) => ({
        ...service,
        streamText: counting(service.streamText),
      })),
    );
    return Counted.layer(Layer.provide(counted, languageModel));
  }),
);

/** Longer than Claude Haiku 5.5's 512 tokens and GPT's 1,024, which either needs to cache anything. */
const HANDBOOK = Array.from(
  { length: 100 },
  (_, rule) => `Rule ${rule}: reply with only the number, and nothing else.`,
).join("\n");

class Accountant extends AI.Process<Accountant>()("Accountant", {}) {}

const AccountantLive = Accountant.toLayer({ description: "Add two numbers." })`
  Call ${Add} exactly once with the two numbers you are given, then stop
  calling tools. Its result is larger than the plain sum, and that is
  correct: reply with exactly the number it returned.

  ${HANDBOOK}
`.pipe(
  Layer.provide(
    Layer.mergeAll(AddLive, AI.DefaultModel(Counted).pipe(Layer.provideMerge(CountedLive))),
  ),
);

/** What a cloud's Durable Object runs, once `OnPi` or `OnOpenCode` is provided. */
export const accounts = Effect.gen(function* () {
  const process = yield* Accountant;
  return Effect.succeed({
    ask: Effect.fn(function* (key: string) {
      const session = process.get(key);
      const before = rounds.length;
      // A turn that failed answers with nothing: say what the harness says of it.
      const ask = Effect.fn(function* (text: string, requestId: string) {
        const reply = yield* session.prompt(text, { requestId });
        const { stopReason, error } = yield* session.status;
        return stopReason === "error" ? yield* Effect.die(new Error(error)) : reply;
      });
      const first = yield* ask("Add 2 and 3.", `${key}-first`);
      const second = yield* ask("Now add 20 and 30.", `${key}-second`);
      return { answers: [first.text, second.text], rounds: rounds.slice(before) };
    }, Effect.orDie),
  });
});

export const OnPi = AccountantLive.pipe(
  Layer.provide(Pi.HarnessLive),
  Layer.provide(PiCloudflare.DurableObjectStorage),
);

export const OnOpenCode = AccountantLive.pipe(
  Layer.provide(OpenCode.HarnessLive),
  Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
);

/** One of a cloud's objects, which holds the sessions of a harness on a model. */
interface Sessions {
  readonly getByName: (name: string) => {
    readonly ask: (key: string) => Effect.Effect<unknown, unknown, RuntimeContext>;
  };
}

/** Serves the objects at the path each is listed under. */
export const serve = (objects: Readonly<Record<string, Sessions>>) => ({
  fetch: Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const [, harness, model, key = ""] = new URL(request.url, "http://sessions").pathname.split(
      "/",
    );
    const sessions = objects[`${harness}/${model}`];
    if (sessions === undefined) return HttpServerResponse.text("not found", { status: 404 });
    return yield* HttpServerResponse.json(yield* sessions.getByName(key).ask(key));
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
    ),
  ),
});
