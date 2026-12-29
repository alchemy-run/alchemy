import type { RoundSettings } from "@alchemy.run/ai/RoundSettings";
import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import BedrockLanguageModelFunctionLive, {
  BedrockLanguageModelFunction,
} from "./language-model-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "BedrockLanguageModel");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy under parallel-suite load. Budget ~150s of
// readiness polling.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// The shared Lambda fixture occasionally answers a transient 5xx under
// parallel load (cold re-init, IAM propagation, Bedrock throttling). Retry
// 5xx only; a genuine 4xx/assertion failure surfaces immediately.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : Effect.succeed(response),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("1 second"), Schedule.recurs(5)]),
    }),
  );

interface StreamPart {
  type: string;
  id?: string;
  name?: string;
  delta?: string;
  reason?: string;
  usage?: { inputTokens?: { total?: number }; outputTokens?: { total?: number } };
}

const parseSse = (sse: string): ReadonlyArray<StreamPart> =>
  sse
    .split("\n\n")
    .map((frame) => frame.replace(/^data:\s*/, "").trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as StreamPart);

describe(
  "Bedrock LanguageModel",
  { tags: ["provider:aws", "provider:aws:bedrock", "provider:aws:lambda", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* Effect.logInfo("Bedrock LanguageModel setup: destroying previous resources");
        yield* sharedStack.destroy();

        yield* Effect.logInfo("Bedrock LanguageModel setup: deploying fixture");
        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* BedrockLanguageModelFunction;
          }).pipe(Effect.provide(BedrockLanguageModelFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");
        const readinessUrl = `${baseUrl}/ping`;

        yield* Effect.logInfo(`Bedrock LanguageModel setup: probing readiness at ${readinessUrl}`);
        yield* HttpClient.get(readinessUrl).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.tapError((error) =>
            Effect.logWarning(
              `Bedrock LanguageModel setup: fixture not ready yet (${String(error)})`,
            ),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      { timeout: 240_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 120_000 });

    test.provider(
      "generateText answers with text, usage, and a terminal finish reason",
      (_stack) =>
        Effect.gen(function* () {
          const response = (yield* send(
            HttpClientRequest.get(`${baseUrl}/generate?prompt=${encodeURIComponent("Say pong.")}`),
          ).pipe(Effect.flatMap((r) => r.json))) as {
            text: string;
            finishReason: string;
            usage: { inputTokens: number; outputTokens: number };
          };

          expect(typeof response.text).toBe("string");
          expect(response.text.length).toBeGreaterThan(0);
          expect(response.usage.inputTokens).toBeGreaterThan(0);
          expect(response.usage.outputTokens).toBeGreaterThan(0);
          // A normal Converse completion (`end_turn`) maps to `stop`.
          expect(["stop", "length"]).toContain(response.finishReason);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "withModelParameters overrides maxTokens at runtime",
      (_stack) =>
        Effect.gen(function* () {
          // The binding's default is maxTokens: 1024; the route clamps to 8
          // via withModelParameters. Truncation proves the override reached
          // Bedrock: the model runs out of budget mid-answer.
          const response = (yield* send(
            HttpClientRequest.get(
              `${baseUrl}/generate-short?prompt=${encodeURIComponent(
                "Write a detailed multi-paragraph essay about the history of infrastructure as code.",
              )}`,
            ),
          ).pipe(Effect.flatMap((r) => r.json))) as { finishReason: string; outputTokens: number };

          expect(response.finishReason).toBe("length");
          expect(response.outputTokens).toBeLessThanOrEqual(8);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "withModelParameters routes a call to another bound model",
      (_stack) =>
        Effect.gen(function* () {
          // The layer binds [nova-micro, nova-lite]; this route overrides
          // modelId to nova-lite. A 200 with text proves the per-call model
          // selection and the multi-model IAM grant both work.
          const response = (yield* send(
            HttpClientRequest.get(
              `${baseUrl}/generate-lite?prompt=${encodeURIComponent("Say pong.")}`,
            ),
          ).pipe(Effect.flatMap((r) => r.json))) as { text: string; finishReason: string };

          expect(response.text.length).toBeGreaterThan(0);
          expect(["stop", "length"]).toContain(response.finishReason);
        }),
      { timeout: 120_000 },
    );

    const cached = (model: string) =>
      send(
        HttpClientRequest.get(`${baseUrl}/cached?model=${model}&run=${crypto.randomUUID()}`),
      ).pipe(Effect.flatMap((r) => r.json)) as Effect.Effect<
        ReadonlyArray<{ total: number; cacheRead: number; cacheWrite: number }>,
        unknown,
        HttpClient.HttpClient
      >;

    test.provider(
      "a cache point has Claude read the prompt from the cache on the next call",
      (_stack) =>
        Effect.gen(function* () {
          const [first, second] = yield* cached("claude");
          expect(first!.cacheWrite).toBeGreaterThan(512);
          expect(second!.cacheRead).toBe(first!.cacheWrite);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "a cache point is left out for a model that is not Claude",
      (_stack) =>
        Effect.gen(function* () {
          const [first, second] = yield* cached("nova");
          expect(first!.cacheWrite).toBe(0);
          expect(second!.total).toBe(first!.total);
        }),
      { timeout: 120_000 },
    );

    const settled = (model: string, settings: RoundSettings, prompt: string) => {
      const query = new URLSearchParams({ model, settings: JSON.stringify(settings), prompt });
      return send(HttpClientRequest.get(`${baseUrl}/settled?${query}`)).pipe(
        Effect.flatMap((r) => r.json),
      ) as Effect.Effect<
        { text: string; finishReason: string; thought: boolean },
        unknown,
        HttpClient.HttpClient
      >;
    };

    test.provider(
      "what a harness asks of a round has Claude think, and leaves out what it refuses",
      (_stack) =>
        Effect.gen(function* () {
          const answer = yield* settled(
            "claude",
            { maxTokens: 6000, temperature: 0.2, reasoning: "high" },
            "How many primes are there between 100 and 150? Work it out carefully, answer with the number.",
          );
          expect(answer).toMatchObject({ finishReason: "stop", thought: true });
          expect(answer.text).toContain("10");
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "what a harness asks of a round limits a model that is not Claude",
      (_stack) =>
        Effect.gen(function* () {
          const answer = yield* settled(
            "nova",
            { maxTokens: 5, temperature: 0, reasoning: "high" },
            "Count from one to fifty in words.",
          );
          expect(answer.finishReason).toBe("length");
        }),
      { timeout: 120_000 },
    );

    const anthropic = <A>(route: string, query: Record<string, string>) =>
      send(
        HttpClientRequest.get(`${baseUrl}/anthropic/${route}?${new URLSearchParams(query)}`),
      ).pipe(Effect.flatMap((r) => r.json)) as Effect.Effect<A, unknown, HttpClient.HttpClient>;

    const anthropicCached = (model: string) =>
      anthropic<ReadonlyArray<{ cacheRead: number; cacheWrite: number; hour: number }>>("cached", {
        model,
        run: crypto.randomUUID(),
      });

    test.provider(
      "AnthropicModel caches what a harness marks for five minutes",
      (_stack) =>
        Effect.gen(function* () {
          const [first, second] = yield* anthropicCached("anthropic");
          expect(first!.cacheWrite).toBeGreaterThan(512);
          expect(first!.hour).toBe(0);
          expect(second!.cacheRead).toBe(first!.cacheWrite);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "AnthropicModel's cache_control keeps it for an hour, or not at all",
      (_stack) =>
        Effect.gen(function* () {
          const [first, second] = yield* anthropicCached("anthropic-hour");
          expect(first!.hour).toBeGreaterThan(512);
          expect(second!.cacheRead).toBe(first!.hour);

          const uncached = yield* anthropicCached("anthropic-uncached");
          expect(uncached.map(({ cacheRead, cacheWrite }) => [cacheRead, cacheWrite])).toEqual([
            [0, 0],
            [0, 0],
          ]);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "AnthropicModel answers as a harness asks",
      (_stack) =>
        Effect.gen(function* () {
          const answer = yield* settled(
            "anthropic",
            { maxTokens: 6000, temperature: 0.2, reasoning: "high" },
            "How many primes are there between 100 and 150? Work it out carefully, answer with the number.",
          );
          expect(answer).toMatchObject({ finishReason: "stop", thought: true });
          expect(answer.text).toContain("10");
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "AnthropicModel streams a tool call and its result",
      (_stack) =>
        Effect.gen(function* () {
          const query = new URLSearchParams({
            model: "anthropic",
            prompt: "What's the weather in Portland?",
          });
          const sse = yield* send(
            HttpClientRequest.get(`${baseUrl}/anthropic/tool-stream?${query}`),
          ).pipe(Effect.flatMap((r) => r.text));
          const parts = parseSse(sse);
          expect(parts.find((part) => part.type === "tool-call")).toMatchObject({
            name: "get_weather",
            params: { city: expect.stringContaining("Portland") },
          });
          expect(parts.find((part) => part.type === "tool-result")).toMatchObject({
            result: { temperatureF: 72 },
          });
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "CreateMessage answers with Anthropic's own response, and its errors",
      (_stack) =>
        Effect.gen(function* () {
          type Raw = { readonly status: number; readonly body: { readonly type: string } };
          expect(yield* anthropic<Raw>("raw", { prompt: "Say pong." })).toMatchObject({
            status: 200,
            body: { type: "message", role: "assistant" },
          });
          // Only the bound model is granted, so another is refused.
          const refused = yield* anthropic<Raw>("raw", {
            prompt: "Say pong.",
            id: "us.anthropic.claude-sonnet-5-5",
          });
          expect(refused).toMatchObject({ status: 403, body: { type: "error" } });
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "CreateResponse answers with OpenAI's own response, whole and streamed, and its errors",
      (_stack) =>
        Effect.gen(function* () {
          const raw = Effect.fn(function* (query: Record<string, string>) {
            const response = yield* send(
              HttpClientRequest.get(`${baseUrl}/openai/raw?${new URLSearchParams(query)}`),
            );
            return (yield* response.json) as unknown as {
              readonly status: number;
              readonly body: string;
            };
          });
          const whole = yield* raw({ prompt: "Say pong." });
          expect(whole.status).toBe(200);
          expect(JSON.parse(whole.body)).toMatchObject({ object: "response", store: false });
          const streamed = yield* raw({ prompt: "Say pong.", stream: "" });
          expect(streamed.status).toBe(200);
          expect(streamed.body).toContain("response.output_text.delta");
          // Only the bound model is granted, so another is refused.
          const refused = yield* raw({ prompt: "Say pong.", id: "us.openai.gpt-5.6-luna" });
          expect(refused.status).toBe(401);
          expect(refused.body).toContain("is not authorized to perform: bedrock:InvokeModel");
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "streamText emits ordered parts: text-start → text-delta+ → text-end → finish",
      (_stack) =>
        Effect.gen(function* () {
          const sse = yield* send(
            HttpClientRequest.get(
              `${baseUrl}/stream?prompt=${encodeURIComponent(
                "Write a short paragraph (around 80 words) about why TypeScript developers might enjoy Effect TS.",
              )}`,
            ),
          ).pipe(Effect.flatMap((r) => r.text));
          const parts = parseSse(sse);

          const startIdx = parts.findIndex((p) => p.type === "text-start");
          const firstDeltaIdx = parts.findIndex((p) => p.type === "text-delta");
          const deltas = parts.filter((p) => p.type === "text-delta");
          const lastDeltaIdx = parts.lastIndexOf(deltas[deltas.length - 1]!);
          const endIdx = parts.findIndex((p) => p.type === "text-end");
          const finishIdx = parts.findIndex((p) => p.type === "finish");

          // Adapter invariant: a text block opens before its first delta and
          // closes before the terminal finish part.
          expect(startIdx).toBeGreaterThanOrEqual(0);
          expect(firstDeltaIdx).toBeGreaterThan(startIdx);
          expect(endIdx).toBeGreaterThan(lastDeltaIdx);
          expect(finishIdx).toBe(parts.length - 1);

          // Bedrock streams one text-delta per contentBlockDelta event — a
          // long response must produce many (a single fused delta would mean
          // the adapter buffered the stream).
          expect(deltas.length).toBeGreaterThan(3);
          const text = deltas.map((p) => p.delta ?? "").join("");
          expect(text.length).toBeGreaterThan(20);

          // The metadata event's usage must survive into the finish part.
          const finish = parts[finishIdx]!;
          expect(finish.usage?.inputTokens?.total).toBeGreaterThan(0);
          expect(finish.usage?.outputTokens?.total).toBeGreaterThan(0);
          expect(["stop", "length"]).toContain(finish.reason);
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "generateText invokes a tool and returns its result",
      (_stack) =>
        Effect.gen(function* () {
          const response = (yield* send(
            HttpClientRequest.get(
              `${baseUrl}/tool?prompt=${encodeURIComponent(
                "What's the weather in San Francisco?",
              )}`,
            ),
          ).pipe(Effect.flatMap((r) => r.json))) as {
            finishReason: string;
            toolCalls: Array<{ id: string; name: string; params: { city: string } }>;
            toolResults: Array<{
              id: string;
              name: string;
              result: { city: string; temperatureF: number; condition: string };
              isFailure: boolean;
            }>;
          };

          expect(response.toolCalls.length).toBeGreaterThan(0);
          const call = response.toolCalls[0]!;
          expect(call.name).toBe("get_weather");
          expect(typeof call.params.city).toBe("string");
          expect(call.params.city.toLowerCase()).toContain("san francisco");

          expect(response.toolResults.length).toBeGreaterThan(0);
          const result = response.toolResults[0]!;
          expect(result.name).toBe("get_weather");
          expect(result.isFailure).toBe(false);
          expect(result.result.temperatureF).toBe(72);
          expect(result.result.condition).toBe("sunny");
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "streamText emits a tool's arguments as they arrive, then calls it",
      (_stack) =>
        Effect.gen(function* () {
          const sse = yield* send(
            HttpClientRequest.get(
              `${baseUrl}/tool-stream?prompt=${encodeURIComponent(
                "What's the weather in Portland?",
              )}`,
            ),
          ).pipe(Effect.flatMap((r) => r.text));
          const parts = parseSse(sse);

          const starts = parts.filter((p) => p.type === "tool-params-start");
          const ends = parts.filter((p) => p.type === "tool-params-end");
          expect(starts.length).toBeGreaterThan(0);
          expect(starts[0]?.name).toBe("get_weather");
          // Adapter invariant: every contentBlockStart-opened tool block is
          // closed by contentBlockStop (or finalize), matched by id.
          expect(new Set(ends.map((p) => p.id))).toEqual(new Set(starts.map((p) => p.id)));

          const firstId = starts[0]!.id!;
          const joined = parts
            .filter((p) => p.type === "tool-params-delta" && p.id === firstId)
            .map((p) => p.delta ?? "")
            .join("");
          const args = yield* Effect.try({
            try: () => JSON.parse(joined) as { city?: string },
            catch: (cause) =>
              new Error(`Invalid concatenated tool arguments ${JSON.stringify(joined)}: ${cause}`),
          });
          expect(typeof args.city).toBe("string");
          expect(args.city!.toLowerCase()).toContain("portland");

          // The finished call follows, and the toolkit's handler answers it.
          expect(parts.find((part) => part.type === "tool-call")).toMatchObject({
            id: firstId,
            name: "get_weather",
            params: args,
          });
          expect(parts.find((part) => part.type === "tool-result")).toMatchObject({
            id: firstId,
            result: { temperatureF: 72 },
          });

          expect(parts[parts.length - 1]?.type).toBe("finish");
        }),
      { timeout: 120_000 },
    );
  },
);
