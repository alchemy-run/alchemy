import * as AI from "@alchemy.run/ai";
import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as AIAzure from "@alchemy.run/ai/Azure";
import * as AIGCP from "@alchemy.run/ai/GCP";
import type { ModelService } from "@alchemy.run/ai/Model";
import * as AIOpenAI from "@alchemy.run/ai/OpenAI";
import { cacheBreakpoint } from "@alchemy.run/ai/PromptCache";
import {
  CurrentRoundSettings,
  maxTokensOf,
  type RoundSettings,
} from "@alchemy.run/ai/RoundSettings";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import type * as Azure from "@alchemy.run/azure";
import { describe, expect, test } from "@alchemy.run/test";
import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import { Credentials as AzureCredentials } from "@distilled.cloud/azure";
import { Credentials as GcpCredentials } from "@distilled.cloud/gcp/Credentials";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel, type Prompt, Tool, type Toolkit } from "effect/ai";
import * as ConfigProvider from "effect/ConfigProvider";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const tags = ["unit"];

class Smart extends AI.Model<Smart>()("smart") {}
class Fast extends AI.Model<Fast>()("fast") {}

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: {
    readonly model?: string;
    readonly max_tokens?: number;
    readonly system?: unknown;
    readonly messages?: unknown;
  };
}

/**
 * Ask `model` one question with `fetch` replaced by one that records the
 * request and refuses it: what the helper is answerable for is the request.
 */
const ask = <Self>(
  model: AI.ModelClass<Self, string>,
  live: Layer.Layer<Self, unknown>,
  env: Record<string, string>,
  prompt: Prompt.RawInput = "Say hello.",
  settings: RoundSettings = {},
  toolkit?: Toolkit.WithHandler<Record<string, Tool.Any>>,
) =>
  Effect.gen(function* () {
    const sent: Array<Sent> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      sent.push({
        url: request.url,
        headers: Object.fromEntries(request.headers),
        body: JSON.parse(await request.text()),
      });
      return Response.json({ error: { message: "refused" } }, { status: 401 });
    }) as typeof globalThis.fetch;
    const service = yield* Effect.service(model as Context.Key<Self, ModelService>).pipe(
      Effect.provide(live),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    yield* LanguageModel.generateText({
      prompt,
      ...(toolkit === undefined ? {} : { toolkit, disableToolCallResolution: true }),
    } as { readonly prompt: Prompt.RawInput }).pipe(
      Effect.provideService(CurrentRoundSettings, settings),
      Effect.provide(service.languageModel),
      Effect.provideService(RuntimeContext, {} as never),
      Effect.exit,
    );
    return sent;
  });

const gptPrompt: Prompt.RawInput = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Hello." },
];

/** The request `AIOpenAI.Model` makes, which a cloud's `OpenAIModel` is to make too. */
const openaiSent = (options: AIOpenAI.ModelOptions, settings: RoundSettings) =>
  Effect.map(
    ask(Fast, AIOpenAI.Model(Fast, options), { OPENAI_API_KEY: "sk-test" }, gptPrompt, settings),
    ([request]) => request!,
  );

/** Run `effect` as a deployed host does: nothing is bound, only read back. */
const runtimeMode = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = globalThis.__ALCHEMY_RUNTIME__;
      globalThis.__ALCHEMY_RUNTIME__ = true;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        globalThis.__ALCHEMY_RUNTIME__ = previous;
      }),
  );

/** Where a request to AWS is signed from. */
const accessKeyId = Redacted.make("AKIATEST");
const secretAccessKey = Redacted.make("secret");
const region = "us-west-2";
const awsHost = Layer.mergeAll(
  Layer.succeed(
    Credentials,
    Effect.succeed({
      accessKeyId,
      secretAccessKey,
      sessionToken: undefined,
      region: Effect.succeed(region),
    }) as never,
  ),
  Layer.succeed(Region, Effect.succeed(region) as never),
  Layer.succeed(AWSEnvironment, Effect.succeed({ accountId: "123456789012", region }) as never),
  FetchHttpClient.layer,
);

/** Who a request to Google Cloud is made as. */
const gcpHost = Layer.mergeAll(
  Layer.succeed(
    GcpCredentials,
    Effect.succeed({ accessToken: Redacted.make("token"), project: "acme" }),
  ),
  FetchHttpClient.layer,
);

/**
 * A deployed host that signs in to Azure and holds the host name of `account`,
 * with the scope of each token it asked for in `scopes`.
 */
const foundryHost = (subdomain = "acme.services.ai.azure.com") => {
  const scopes: Array<string> = [];
  const host = Layer.mergeAll(
    Layer.succeed(
      AzureCredentials,
      Effect.succeed({
        token: (scope: string) =>
          Effect.sync(() => {
            scopes.push(scope);
            return Redacted.make("token");
          }),
        subscriptionId: "",
        apiBaseUrl: "https://management.azure.com",
      } as never),
    ),
    FetchHttpClient.layer,
    // The deployed host's: it holds the account's host name, bound at deploy.
    Layer.succeed(RuntimeContext, {
      Type: "Azure.Functions.Function",
      id: "Api",
      env: {},
      get: <T>(key: string) =>
        Effect.succeed((key.includes("Foundry") ? subdomain : undefined) as T | undefined),
      set: () => Effect.succeed("Foundry"),
    }),
  );
  const account = Effect.succeed({
    LogicalId: "Foundry",
    customSubDomainName: Output.literal("acme"),
  } as unknown as Azure.CognitiveServices.Account);
  return { host, account, scopes, subdomain };
};

describe("AI models on Anthropic and OpenAI", { tags }, () => {
  test.effect("an Anthropic model sends the id and the key read from ANTHROPIC_API_KEY", () =>
    Effect.gen(function* () {
      const [request] = yield* ask(
        Smart,
        AIAnthropic.Model(Smart, { model: "claude-opus-5-5", parameters: { max_tokens: 16_000 } }),
        { ANTHROPIC_API_KEY: "sk-ant-test" },
      );
      expect(request?.url.startsWith("https://api.anthropic.com/v1/messages")).toBe(true);
      expect(request?.headers["x-api-key"]).toBe("sk-ant-test");
      expect(request?.body.model).toBe("claude-opus-5-5");
      expect(request?.body.max_tokens).toBe(16_000);
    }),
  );

  test.effect("a cache breakpoint a harness sets is on the block it ends", () =>
    Effect.gen(function* () {
      const [request] = yield* ask(
        Smart,
        AIAnthropic.Model(Smart, { model: "claude-opus-5-5" }),
        { ANTHROPIC_API_KEY: "sk-ant-test" },
        [
          { role: "system", content: "Be brief.", options: cacheBreakpoint("1h") },
          { role: "user", content: "Hello.", options: cacheBreakpoint() },
        ],
      );
      expect(request?.body.system).toMatchObject([
        { text: "Be brief.", cache_control: { type: "ephemeral", ttl: "1h" } },
      ]);
      expect(request?.body.messages).toMatchObject([
        { role: "user", content: [{ text: "Hello.", cache_control: { type: "ephemeral" } }] },
      ]);
    }),
  );

  test.effect("cache_control on the model decides how long what the harness marks is kept", () =>
    Effect.gen(function* () {
      const marksOf = Effect.fn(function* (cache_control: { type: "ephemeral"; ttl: "1h" } | null) {
        const [request] = yield* ask(
          Smart,
          AIAnthropic.Model(Smart, { model: "claude-opus-5-5", parameters: { cache_control } }),
          { ANTHROPIC_API_KEY: "sk-ant-test" },
          [
            { role: "system", content: "Be brief.", options: cacheBreakpoint() },
            { role: "user", content: "Hello.", options: cacheBreakpoint() },
            { role: "assistant", content: "Hi." },
            {
              role: "user",
              content: [{ type: "text", text: "Again.", options: cacheBreakpoint() }],
            },
          ],
        );
        const body = request?.body as {
          readonly system: ReadonlyArray<{ readonly cache_control?: unknown }>;
          readonly messages: ReadonlyArray<{
            readonly content: ReadonlyArray<{ readonly cache_control?: unknown }>;
          }>;
        };
        return [...body.system, ...body.messages.flatMap(({ content }) => content)].map(
          (block) => block.cache_control ?? null,
        );
      });
      const hour = { type: "ephemeral" as const, ttl: "1h" as const };
      expect(yield* marksOf(hour)).toEqual([hour, hour, null, hour]);
      expect(yield* marksOf(null)).toEqual([null, null, null, null]);
    }),
  );

  test.effect("an OpenAI model sends the id and the key read from OPENAI_API_KEY", () =>
    Effect.gen(function* () {
      const [request] = yield* ask(Fast, AIOpenAI.Model(Fast, { model: "gpt-5.4-mini" }), {
        OPENAI_API_KEY: "sk-test",
      });
      expect(request?.url).toBe("https://api.openai.com/v1/responses");
      expect(request?.headers.authorization).toBe("Bearer sk-test");
      expect(request?.body.model).toBe("gpt-5.4-mini");
    }),
  );

  test.effect("a key passed as a value is used as it is, and the API can be elsewhere", () =>
    Effect.gen(function* () {
      const [request] = yield* ask(
        Fast,
        AIOpenAI.Model(Fast, {
          model: "gpt-5.4-mini",
          apiKey: Redacted.make("sk-own"),
          apiUrl: "https://proxy.example/v1",
        }),
        {},
      );
      expect(request?.url).toBe("https://proxy.example/v1/responses");
      expect(request?.headers.authorization).toBe("Bearer sk-own");
    }),
  );

  test.effect("what the LLM can take is said on the Layer, and the harness reads it there", () =>
    Effect.gen(function* () {
      const optionsOf = <Self>(
        model: AI.ModelClass<Self, string>,
        live: Layer.Layer<Self, unknown>,
      ) =>
        Effect.service(model as Context.Key<Self, ModelService>).pipe(
          Effect.map((service) => service.options),
          Effect.provide(live),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
        );
      const never = Layer.succeed(LanguageModel.LanguageModel, undefined as never);

      expect(
        yield* optionsOf(
          Smart,
          AIAnthropic.Model(Smart, {
            model: "claude-opus-5-5",
            apiKey: Redacted.make("sk-ant-test"),
            contextWindow: 200_000,
            images: true,
          }),
        ),
      ).toEqual({ contextWindow: 200_000, images: true });
      expect(
        yield* optionsOf(
          Fast,
          AIOpenAI.Model(Fast, {
            model: "gpt-5.4-mini",
            apiKey: Redacted.make("sk-test"),
            maxTokens: 4096,
          }),
        ),
      ).toEqual({ maxTokens: 4096 });
      expect(yield* optionsOf(Fast, Fast.layer(never, { contextWindow: 32_000 }))).toEqual({
        contextWindow: 32_000,
      });
      expect(yield* optionsOf(Fast, Fast.layer(never))).toEqual({});
    }),
  );

  /** What an Anthropic request says about how to answer, given what a harness asked. */
  const claude = (
    model: string,
    settings: RoundSettings,
    parameters?: AIAnthropic.ModelOptions["parameters"],
  ) =>
    ask(
      Smart,
      AIAnthropic.Model(Smart, { model, parameters }),
      { ANTHROPIC_API_KEY: "sk-ant-test" },
      undefined,
      settings,
    ).pipe(
      Effect.map(([request]) => {
        const { model: _, messages: __, system: ___, ...rest } = request!.body;
        return rest as Record<string, unknown>;
      }),
    );
  const adaptive = { type: "adaptive", display: "summarized" };

  test.effect("what a harness asks of a round is said as each Claude takes it", () =>
    Effect.gen(function* () {
      const asked = { maxTokens: 4000, temperature: 0.2, reasoning: "xhigh" } as const;
      // From 4.7 there is no temperature to set, and thinking is an effort.
      expect(yield* claude("claude-opus-5-5", asked)).toEqual({
        max_tokens: 4000,
        thinking: adaptive,
        output_config: { effort: "xhigh" },
      });
      // 4.6 has no `xhigh`, and takes a temperature only when it does not think.
      expect(yield* claude("claude-sonnet-4-6", asked)).toEqual({
        max_tokens: 4000,
        thinking: adaptive,
        output_config: { effort: "high" },
      });
      expect(yield* claude("claude-sonnet-4-6", { maxTokens: 4000, temperature: 0.2 })).toEqual({
        max_tokens: 4000,
        temperature: 0.2,
      });
      // Before that thinking is a budget, which the answer's limit has to hold as well.
      expect(yield* claude("claude-haiku-4-5", asked)).toEqual({
        max_tokens: 20_384,
        thinking: { type: "enabled", budget_tokens: 16_384 },
      });
      expect(yield* claude("claude-3-5-haiku-20241022", asked)).toEqual({
        max_tokens: 4000,
        temperature: 0.2,
      });
    }),
  );

  test.effect("what a user sets on a Claude wins over what the harness asks", () =>
    Effect.gen(function* () {
      expect(
        yield* claude(
          "claude-opus-5-5",
          { maxTokens: 4000, reasoning: "low" },
          { max_tokens: 16_000, output_config: { effort: "max" } },
        ),
      ).toEqual({ max_tokens: 16_000, output_config: { effort: "max" } });
      expect(
        yield* claude("claude-haiku-4-5", { reasoning: "high" }, { max_tokens: 4096 }),
      ).toEqual({ max_tokens: 4096, thinking: { type: "enabled", budget_tokens: 3072 } });
    }),
  );

  test.effect("what a harness asks of a round is said as each OpenAI model takes it", () =>
    Effect.gen(function* () {
      const openai = (
        model: string,
        settings: RoundSettings,
        parameters?: AIOpenAI.ModelOptions["parameters"],
      ) =>
        ask(
          Fast,
          AIOpenAI.Model(Fast, { model, parameters }),
          { OPENAI_API_KEY: "sk-test" },
          undefined,
          settings,
        ).pipe(
          Effect.map(([request]) => {
            const { max_output_tokens, temperature, reasoning } = request!.body as Record<
              string,
              unknown
            >;
            return { max_output_tokens, temperature, reasoning };
          }),
        );
      const asked = { maxTokens: 4000, temperature: 0.2, reasoning: "max" } as const;
      const effort = (level: string) => ({
        max_output_tokens: 4000,
        temperature: undefined,
        reasoning: { effort: level },
      });
      expect(yield* openai("gpt-6-sol", asked)).toEqual(effort("max"));
      expect(yield* openai("gpt-5.4-mini", asked)).toEqual(effort("xhigh"));
      expect(yield* openai("gpt-5.4-mini", { ...asked, reasoning: "minimal" })).toEqual(
        effort("low"),
      );
      expect(yield* openai("gpt-5-mini", { ...asked, reasoning: "minimal" })).toEqual(
        effort("minimal"),
      );
      expect(yield* openai("o3", asked)).toEqual(effort("high"));
      // A model that does not reason takes the temperature.
      expect(yield* openai("gpt-4.1-mini", asked)).toEqual({
        max_output_tokens: 4000,
        temperature: 0.2,
        reasoning: undefined,
      });
      expect(
        yield* openai("gpt-5.4-mini", asked, {
          max_output_tokens: 9000,
          reasoning: { effort: "low" },
        }),
      ).toEqual({
        max_output_tokens: 9000,
        temperature: undefined,
        reasoning: { effort: "low" },
      });
    }),
  );

  test.effect("an answer is limited only when somebody set a limit", () =>
    Effect.sync(() => {
      expect(maxTokensOf(undefined, {})).toBe(undefined);
      expect(maxTokensOf(8192, {})).toBe(undefined);
      expect(maxTokensOf(2000, {})).toBe(2000);
      expect(maxTokensOf(undefined, { maxTokens: 32_000 })).toBe(32_000);
      expect(maxTokensOf(8192, { maxTokens: 8192 })).toBe(8192);
      expect(maxTokensOf(2000, { maxTokens: 32_000 })).toBe(2000);
    }),
  );

  test.effect("Claude is told a number is a number, and OpenAI what the harness says", () =>
    Effect.gen(function* () {
      const parameters = Tool.getJsonSchemaFromSchema(Schema.Struct({ a: Schema.Number }));
      const toolkit = {
        // As Pi and OpenCode describe a tool: JSON Schema, which nothing here runs.
        tools: { add: Tool.dynamic("add", { parameters }).annotate(Tool.Strict, false) },
        handle: () => Effect.die("never run"),
      } as unknown as Toolkit.WithHandler<Record<string, Tool.Any>>;
      const toolsOf = Effect.fn(function* <Self>(
        model: AI.ModelClass<Self, string>,
        live: Layer.Layer<Self, unknown>,
      ) {
        const env = { ANTHROPIC_API_KEY: "sk-ant-test", OPENAI_API_KEY: "sk-test" };
        const [request] = yield* ask(model, live, env, undefined, undefined, toolkit);
        return JSON.stringify((request!.body as { readonly tools?: unknown }).tools);
      });
      const claude = yield* toolsOf(Smart, AIAnthropic.Model(Smart, { model: "claude-opus-5-5" }));
      expect(claude).toContain('"a":{"type":"number"}');
      expect(claude).not.toContain("NaN");
      const openai = yield* toolsOf(Fast, AIOpenAI.Model(Fast, { model: "gpt-5.4-mini" }));
      expect(openai).toContain("NaN");
    }),
  );

  test.effect(
    "Claude on Bedrock is sent what Claude on Anthropic is, signed and without a key",
    () =>
      Effect.gen(function* () {
        const parameters = { cache_control: { type: "ephemeral", ttl: "1h" } } as const;
        const prompt: Prompt.RawInput = [
          { role: "system", content: "Be brief.", options: cacheBreakpoint() },
          { role: "user", content: "Hello." },
        ];
        const settings: RoundSettings = { maxTokens: 4000, temperature: 0.2, reasoning: "high" };
        const [bedrock] = yield* ask(
          Smart,
          AIAWS.AnthropicModel(Smart, { model: "us.anthropic.claude-opus-5-5", parameters }).pipe(
            Layer.provide(awsHost),
          ),
          {},
          prompt,
          settings,
        );
        const [anthropic] = yield* ask(
          Smart,
          AIAnthropic.Model(Smart, { model: "claude-opus-5-5", parameters }),
          { ANTHROPIC_API_KEY: "sk-ant-test" },
          prompt,
          settings,
        );
        expect(bedrock?.url).toBe(
          "https://bedrock-runtime.us-west-2.amazonaws.com/anthropic/v1/messages",
        );
        expect(bedrock?.headers.authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/us-west-2\/bedrock\/aws4_request/,
        );
        expect(bedrock?.headers["anthropic-version"]).toBe("2023-06-01");
        expect(bedrock?.headers["x-api-key"]).toBe(undefined);
        expect(anthropic?.body.system).toMatchObject([{ cache_control: parameters.cache_control }]);
        expect(bedrock?.body).toEqual({
          ...anthropic?.body,
          model: "us.anthropic.claude-opus-5-5",
        });
      }),
  );

  test.effect(
    "an OpenAI model on Bedrock is sent what one on OpenAI is, signed and without a key",
    () =>
      Effect.gen(function* () {
        const asked: RoundSettings = { maxTokens: 4000, temperature: 0.2, reasoning: "max" };
        const both = Effect.fn(function* (id: string, model: string) {
          const parameters = { store: false };
          const [bedrock] = yield* ask(
            Fast,
            AIAWS.OpenAIModel(Fast, { model: id, parameters }).pipe(Layer.provide(awsHost)),
            {},
            gptPrompt,
            asked,
          );
          return { bedrock, openai: yield* openaiSent({ model, parameters }, asked) };
        });
        const { bedrock, openai } = yield* both("us.openai.gpt-5.6-luna", "gpt-5.6-luna");
        expect(bedrock?.url).toBe(
          "https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1/responses",
        );
        expect(bedrock?.headers.authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/us-west-2\/bedrock\/aws4_request/,
        );
        expect(openai.body).toMatchObject({ reasoning: { effort: "max" }, store: false });
        expect(bedrock?.body).toEqual({ ...openai.body, model: "us.openai.gpt-5.6-luna" });
        // What a model takes is known by its name under Bedrock's prefix.
        const older = yield* both("us-gov.openai.gpt-5.4", "gpt-5.4");
        expect(older.openai.body).toMatchObject({ reasoning: { effort: "xhigh" } });
        expect(older.bedrock?.body).toEqual({
          ...older.openai.body,
          model: "us-gov.openai.gpt-5.4",
        });
      }),
  );

  test.effect(
    "Claude on Vertex AI is sent what Claude on Anthropic is, as Vertex AI takes it",
    () =>
      Effect.gen(function* () {
        const parameters = { cache_control: { type: "ephemeral", ttl: "1h" } } as const;
        const prompt: Prompt.RawInput = [
          { role: "system", content: "Be brief.", options: cacheBreakpoint() },
          { role: "user", content: "Hello." },
        ];
        const settings: RoundSettings = { maxTokens: 4000, reasoning: "high" };
        const vertex = (location?: string) =>
          ask(
            Smart,
            AIGCP.AnthropicModel(Smart, { model: "claude-opus-5-5", location, parameters }).pipe(
              Layer.provide(gcpHost),
            ),
            {},
            prompt,
            settings,
          );
        const [request] = yield* vertex();
        const [anthropic] = yield* ask(
          Smart,
          AIAnthropic.Model(Smart, { model: "claude-opus-5-5", parameters }),
          { ANTHROPIC_API_KEY: "sk-ant-test" },
          prompt,
          settings,
        );
        const { model: _, ...body } = anthropic!.body;
        expect(request?.body).toEqual({ ...body, anthropic_version: "vertex-2023-10-16" });
        expect(request?.headers.authorization).toBe("Bearer token");
        expect(request?.headers["anthropic-version"]).toBe(undefined);
        const path = (location: string) =>
          `/v1/projects/acme/locations/${location}/publishers/anthropic/models/claude-opus-5-5:rawPredict`;
        expect(request?.url).toBe(`https://aiplatform.googleapis.com${path("global")}`);
        expect((yield* vertex("eu"))[0]?.url).toBe(
          `https://aiplatform.eu.rep.googleapis.com${path("eu")}`,
        );
        expect((yield* vertex("us-east5"))[0]?.url).toBe(
          `https://us-east5-aiplatform.googleapis.com${path("us-east5")}`,
        );
      }),
  );

  test.effect("an OpenAI model on Vertex AI is sent what one on OpenAI is, as the host", () =>
    Effect.gen(function* () {
      const asked: RoundSettings = { maxTokens: 4000, reasoning: "high" };
      const options = { model: "gpt-6-luna", parameters: { store: false } };
      const vertex = (location?: string) =>
        ask(
          Fast,
          AIGCP.OpenAIModel(Fast, { ...options, location }).pipe(Layer.provide(gcpHost)),
          {},
          gptPrompt,
          asked,
        );
      const [request] = yield* vertex();
      expect(request?.body).toEqual((yield* openaiSent(options, asked)).body);
      expect(request?.headers.authorization).toBe("Bearer token");
      const path = (location: string) =>
        `/v1/projects/acme/locations/${location}/publishers/openai/v1/responses`;
      expect(request?.url).toBe(`https://aiplatform.googleapis.com${path("global")}`);
      expect((yield* vertex("us"))[0]?.url).toBe(
        `https://aiplatform.us.rep.googleapis.com${path("us")}`,
      );
    }),
  );

  test.effect(
    "Claude on Microsoft Foundry is sent what Claude on Anthropic is, by its deployment's name",
    () =>
      Effect.gen(function* () {
        const parameters = { cache_control: { type: "ephemeral", ttl: "1h" } } as const;
        const prompt: Prompt.RawInput = [
          { role: "system", content: "Be brief.", options: cacheBreakpoint() },
          { role: "user", content: "Hello." },
        ];
        const settings: RoundSettings = { maxTokens: 4000, reasoning: "high" };
        const { host, account, scopes, subdomain } = foundryHost();
        const foundry = (deployment?: string) =>
          ask(
            Smart,
            AIAzure.AnthropicModel(Smart, {
              model: "claude-opus-5-5",
              account,
              deployment,
              parameters,
            }).pipe(Layer.provide(host)),
            {},
            prompt,
            settings,
          ).pipe(runtimeMode, Effect.provide(host));
        const [request] = yield* foundry();
        const [anthropic] = yield* ask(
          Smart,
          AIAnthropic.Model(Smart, { model: "claude-opus-5-5", parameters }),
          { ANTHROPIC_API_KEY: "sk-ant-test" },
          prompt,
          settings,
        );
        expect(request?.body).toEqual(anthropic!.body);
        expect(request?.url).toBe(`https://${subdomain}/anthropic/v1/messages`);
        expect(request?.headers.authorization).toBe("Bearer token");
        expect(request?.headers["anthropic-version"]).toBe("2023-06-01");
        expect(scopes).toEqual(["https://ai.azure.com/.default"]);
        // The name only says where the request goes: the settings are the model's.
        expect((yield* foundry("smart"))[0]?.body).toEqual({ ...anthropic!.body, model: "smart" });
      }),
    { exclusive: true },
  );

  test.effect(
    "an OpenAI model on Azure is sent what one on OpenAI is, by its deployment's name",
    () =>
      Effect.gen(function* () {
        const { host, account, scopes, subdomain } = foundryHost("acme.openai.azure.com");
        const asked: RoundSettings = { maxTokens: 4000, reasoning: "high" };
        const options = { model: "gpt-6-luna", parameters: { store: false } };
        const azure = (deployment?: string) =>
          ask(
            Fast,
            AIAzure.OpenAIModel(Fast, { ...options, account, deployment }).pipe(
              Layer.provide(host),
            ),
            {},
            gptPrompt,
            asked,
          ).pipe(runtimeMode, Effect.provide(host));
        const [request] = yield* azure();
        const openai = yield* openaiSent(options, asked);
        expect(request?.body).toEqual(openai.body);
        expect(request?.url).toBe(`https://${subdomain}/openai/v1/responses`);
        expect(request?.headers.authorization).toBe("Bearer token");
        expect(scopes).toEqual(["https://cognitiveservices.azure.com/.default"]);
        expect((yield* azure("chat"))[0]?.body).toEqual({ ...openai.body, model: "chat" });
      }),
    { exclusive: true },
  );

  test.effect("a missing key fails where the Layer is built", () =>
    Effect.gen(function* () {
      const exit = yield* ask(
        Smart,
        AIAnthropic.Model(Smart, { model: "claude-opus-5-5" }),
        {},
      ).pipe(Effect.exit);
      expect(exit._tag).toBe("Failure");
    }),
  );
});
