/**
 * A session on Pi and on OpenCode whose model is Claude on Bedrock, in a
 * Worker, which signs with the role Alchemy creates for it.
 *
 * `POST /<harness>/<api>/<key>` gives a session two messages, each of which it has
 * to answer with a tool, and reads its answers and what each round of its
 * model read from the prompt cache. The model is called through Anthropic's
 * API (`anthropic`) or Bedrock's own (`converse`).
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Pi from "@alchemy.run/pi";
import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
import { LanguageModel, type Response } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AddLive, Add } from "../Processes.ts";

class Claude extends AI.Model<Claude>()("claude") {}

const model = "us.anthropic.claude-haiku-5-5";
const AnthropicLive = AIAWS.AnthropicModel(Claude, { model });
const ConverseLive = AIAWS.Model(Claude, { model });

/** Input tokens of a round on the model: all of them, and those read from the cache. */
interface Round {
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

/** The same Claude, with what each round used written down. */
class Counted extends AI.Model<Counted>()("counted") {}

const CountedLive = Layer.unwrap(
  Effect.gen(function* () {
    const { languageModel } = yield* Claude;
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

/** Longer than the 512 tokens Claude Haiku 5.5 needs to cache anything. */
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

const accounts = Effect.gen(function* () {
  const process = yield* Accountant;
  return Effect.succeed({
    ask: Effect.fn(function* (key: string) {
      const session = process.get(key);
      const before = rounds.length;
      const first = yield* session.prompt("Add 2 and 3.", { requestId: `${key}-first` });
      const second = yield* session.prompt("Now add 20 and 30.", { requestId: `${key}-second` });
      return { answers: [first.text, second.text], rounds: rounds.slice(before) };
    }, Effect.orDie),
  });
});

const OnPi = AccountantLive.pipe(
  Layer.provide(Pi.HarnessLive),
  Layer.provide(PiCloudflare.DurableObjectStorage),
);

const OnOpenCode = AccountantLive.pipe(
  Layer.provide(OpenCode.HarnessLive),
  Layer.provide(OpenCodeCloudflare.DurableObjectStorage),
);

export class PiAnthropic extends Cloudflare.DurableObject<PiAnthropic>()(
  "PiAnthropic",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(AnthropicLive)))),
) {}

export class PiConverse extends Cloudflare.DurableObject<PiConverse>()(
  "PiConverse",
  accounts.pipe(Effect.provide(OnPi.pipe(Layer.provide(ConverseLive)))),
) {}

export class OpenCodeAnthropic extends Cloudflare.DurableObject<OpenCodeAnthropic>()(
  "OpenCodeAnthropic",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(AnthropicLive)))),
) {}

export class OpenCodeConverse extends Cloudflare.DurableObject<OpenCodeConverse>()(
  "OpenCodeConverse",
  accounts.pipe(Effect.provide(OnOpenCode.pipe(Layer.provide(ConverseLive)))),
) {}

export default class BedrockSessions extends Cloudflare.Worker<BedrockSessions>()(
  "BedrockSessions",
  { main: import.meta.url },
  Effect.gen(function* () {
    const objects = {
      "pi/anthropic": yield* PiAnthropic,
      "pi/converse": yield* PiConverse,
      "opencode/anthropic": yield* OpenCodeAnthropic,
      "opencode/converse": yield* OpenCodeConverse,
    };
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, harness, api, key = ""] = new URL(request.url, "http://sessions").pathname.split(
          "/",
        );
        const object = objects[`${harness}/${api}` as keyof typeof objects];
        if (object === undefined) return HttpServerResponse.text("not found", { status: 404 });
        return yield* HttpServerResponse.json(yield* object.getByName(key).ask(key));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}
