import * as AI from "@alchemy.run/ai";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import { HarnessLive } from "@alchemy.run/nanocode";
import * as NanocodeAWS from "@alchemy.run/nanocode/AWS";
import * as NanocodeAzure from "@alchemy.run/nanocode/Azure";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { Native } from "@alchemy.run/nanocode/Native";
import { describe, expect, test } from "@alchemy.run/test";
import { Credentials as AwsCredentials } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import { Credentials as AzureCredentials } from "@distilled.cloud/azure";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientRequest } from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// Both dispatchers on the identity path: the embedded one (`bedrockModel`,
// `azureModel`) and the Worker an Agent uses as its egress (`bedrockEgress`,
// `azureEgress`). Each runs over the provider's real binding, with an
// identity and a cloud that are stubbed at the binding's own seams.

class Direct extends AI.Model<Direct>()("direct") {}
class Agent extends (AI.Process<Agent>()("Identity", {
  description: "Test identity dispatch.",
})`Answer simply.`) {}

const sse = (frames: readonly { type: string; [field: string]: unknown }[]) =>
  frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");
const claude = sse([
  {
    type: "message_start",
    message: {
      id: "msg_1",
      model: "claude-haiku-5-5",
      type: "message",
      role: "assistant",
      content: [],
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 1 },
  },
  { type: "message_stop" },
]);
const item = {
  id: "msg_1",
  role: "assistant",
  type: "message",
  content: [{ type: "output_text", text: "Hello" }],
  status: "completed",
};
const codex = sse([
  { type: "response.created", response: { id: "resp_1", status: "in_progress" } },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, content: [], status: "in_progress" },
  },
  {
    type: "response.output_text.delta",
    content_index: 0,
    delta: "Hello",
    item_id: item.id,
    output_index: 0,
  },
  { type: "response.output_item.done", output_index: 0, item },
  {
    type: "response.completed",
    response: {
      id: "resp_1",
      status: "completed",
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  },
]);
const events = (text: string, status = 200) =>
  new Response(text, { status, headers: { "content-type": "text/event-stream" } });

const cloud = (sent: HttpClientRequest[], answer: () => Response) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        sent.push(request);
        return HttpClientResponse.fromWeb(request, answer());
      }),
    ),
  );

/** Bedrock's binding as a role in us-west-2. */
const aws = (sent: HttpClientRequest[], answer: () => Response) =>
  Bedrock.AnthropicMessagesHttp.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          AwsCredentials,
          Effect.succeed({
            accessKeyId: Redacted.make("AKIDEXAMPLE"),
            secretAccessKey: Redacted.make("secret"),
            sessionToken: Redacted.make("session"),
            region: "us-west-2",
          }),
        ),
        Layer.succeed(Region, Effect.succeed("us-west-2")),
        cloud(sent, answer),
      ),
    ),
  );

/** Azure OpenAI's binding as an identity whose token is `entra-token`. */
const azure = (sent: HttpClientRequest[], answer: () => Response) =>
  CognitiveServices.OpenAICreateResponseHttp.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          AzureCredentials,
          Effect.succeed({
            token: () => Effect.succeed(Redacted.make("entra-token")),
            subscriptionId: "",
            apiBaseUrl: "https://management.azure.com",
          } as unknown as Effect.Success<AzureCredentials["Service"]>),
        ),
        cloud(sent, answer),
      ),
    ),
  );

const account = (customSubDomainName: string | undefined) => ({
  accountId: "/subscriptions/s/resourceGroups/g/providers/Microsoft.CognitiveServices/accounts/a",
  customSubDomainName,
});
const json = (request: HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? JSON.parse(new TextDecoder().decode(request.body.body))
    : undefined;

const prompted = <E>(model: Layer.Layer<Direct, E>) =>
  Effect.gen(function* () {
    return yield* (yield* Agent).get("identity").prompt("hello");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
        Layer.provideMerge(Layer.mergeAll(model, SqliteStorage(":memory:"))),
      ),
    ),
  );

/** What the egress Worker answers `request` with. */
const served = <E, R>(
  worker: Effect.Effect<
    { fetch: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> },
    never,
    never
  >,
  request: Request,
) =>
  Effect.gen(function* () {
    const { fetch } = yield* worker;
    return HttpServerResponse.toWeb(yield* fetch);
  }).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
  );

describe("Nanocode by the host's identity", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect(
    "an embedded Claude model signs its Messages request for Bedrock, with no key",
    () => {
      const sent: HttpClientRequest[] = [];
      const model = "us.anthropic.claude-sonnet-5-5";
      return Effect.gen(function* () {
        const reply = yield* prompted(
          NanocodeAWS.bedrockModel(Direct, { model }).pipe(
            Layer.provide(aws(sent, () => events(claude))),
          ),
        );
        expect(reply.text).toBe("Hello");
        expect(sent).toHaveLength(1);
        const [request] = sent;
        expect(request!.url).toBe(
          "https://bedrock-runtime.us-west-2.amazonaws.com/anthropic/v1/messages",
        );
        expect(request!.headers.authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/bedrock\/aws4_request/,
        );
        expect(request!.headers["x-api-key"]).toBeUndefined();
        expect(request!.headers["anthropic-version"]).toBe("2023-06-01");
        const body = json(request!);
        expect(body).toMatchObject({ model, stream: true });
        // Bedrock refuses the SDK's session metadata: the shared normalization ran.
        expect(body.metadata).toBeUndefined();
      });
    },
  );

  test.effect(
    "an embedded model sends its Responses request to the deployment with a token",
    () => {
      const sent: HttpClientRequest[] = [];
      return Effect.gen(function* () {
        const reply = yield* prompted(
          NanocodeAzure.azureModel(Direct, {
            provider: "codex",
            model: "gpt-6.1-sol",
            account: account("Acme-AI"),
            deployment: { deploymentName: "chat" },
          }).pipe(Layer.provide(azure(sent, () => events(codex)))),
        );
        expect(reply.text).toBe("Hello");
        expect(sent).toHaveLength(1);
        const [request] = sent;
        expect(request!.url).toBe("https://acme-ai.openai.azure.com/openai/v1/responses");
        expect(request!.headers.authorization).toBe("Bearer entra-token");
        expect(request!.headers["api-key"]).toBeUndefined();
        expect(json(request!)).toMatchObject({ model: "chat", stream: true });
      });
    },
  );

  test.effect("an embedded Azure model without a subdomain or deployment sends nothing", () =>
    Effect.gen(function* () {
      for (const [subdomain, deploymentName] of [
        [undefined, "chat"],
        ["acme", " "],
      ] as const) {
        const sent: HttpClientRequest[] = [];
        const egress = yield* NanocodeAzure.azure(account(subdomain), { deploymentName }).pipe(
          Effect.provide(azure(sent, () => events(codex))),
        );
        const { dispatch } = new Native({ provider: "codex", model: "gpt-6.1-sol", egress });
        // The harness sends a refused request again, so this asks the dispatcher once.
        const body = new TextEncoder().encode(JSON.stringify({ model: "gpt-6.1-sol" }));
        const response = yield* Effect.promise((signal) =>
          dispatch(
            {
              provider: "codex",
              method: "POST",
              endpoint: "https://api.openai.com/v1/responses",
              headers: [["authorization", "Bearer placeholder"]],
              body,
              length: body.length,
              origin: null,
              subagent: null,
            },
            signal,
            {
              dispatch_id: 0,
              started_ms: 0,
              body_read_wait_ms: 0,
              body_reads: 0,
              bytes: 0,
              max_chunk_gap_ms: 0,
              runtime_id: "test",
            },
          ),
        );
        expect(response.status).toBe(400);
        expect(yield* Effect.promise(() => response.json())).toMatchObject({
          error: { type: "invalid_request_error" },
        });
        expect(sent).toHaveLength(0);
      }
    }),
  );

  test.effect("an egress Worker signs the runner's Messages request and streams the answer", () => {
    const sent: HttpClientRequest[] = [];
    const worker = NanocodeAWS.bedrockEgress("us.anthropic.claude-sonnet-5-5").pipe(
      Effect.provide(aws(sent, () => events(claude))),
    );
    const ask = (init: RequestInit, url = "https://api.anthropic.com/v1/messages") =>
      served(worker, new Request(url, init)).pipe(Effect.provide(RuntimeContext.phantom));
    return Effect.gen(function* () {
      const response = yield* ask({
        method: "POST",
        headers: { "x-api-key": "runner-placeholder", "anthropic-beta": "tools-2024" },
        body: JSON.stringify({ model: "m", metadata: { user_id: "{}" }, messages: [] }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(yield* Effect.promise(() => response.text())).toBe(claude);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe(
        "https://bedrock-runtime.us-west-2.amazonaws.com/anthropic/v1/messages",
      );
      expect(sent[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
      expect(sent[0]!.headers["x-api-key"]).toBeUndefined();
      expect(sent[0]!.headers["anthropic-beta"]).toBe("tools-2024");
      expect(json(sent[0]!)).toEqual({ model: "m", messages: [] });

      // Anything that is not this backend's model request is refused, not forwarded.
      for (const refused of [
        yield* ask({ method: "GET" }),
        yield* ask({ method: "POST", body: "{}" }, "https://api.openai.com/v1/responses"),
        yield* ask({ method: "POST", body: "{}" }, "https://example.com/v1/messages"),
      ])
        expect(refused.status).toBe(403);
      expect(sent).toHaveLength(1);
    });
  });

  test.effect("an egress Worker passes a refusal through, and fails closed without config", () => {
    const sent: HttpClientRequest[] = [];
    const refusal = '{"error":{"code":"429","message":"slow down"}}';
    const ask = (subdomain: string | undefined) =>
      served(
        NanocodeAzure.azureEgress(account(subdomain), { deploymentName: "chat" }).pipe(
          Effect.provide(azure(sent, () => new Response(refusal, { status: 429 }))),
        ),
        new Request("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { authorization: "Bearer runner-placeholder" },
          body: JSON.stringify({ model: "gpt-6.1-sol", input: "hi" }),
        }),
      ).pipe(Effect.provide(RuntimeContext.phantom));
    return Effect.gen(function* () {
      const response = yield* ask("acme");
      expect(response.status).toBe(429);
      expect(yield* Effect.promise(() => response.text())).toBe(refusal);
      expect(sent[0]!.url).toBe("https://acme.openai.azure.com/openai/v1/responses");
      expect(sent[0]!.headers.authorization).toBe("Bearer entra-token");
      expect(json(sent[0]!)).toEqual({ model: "chat", input: "hi" });

      const closed = yield* ask(undefined);
      expect(closed.status).toBe(400);
      expect(yield* Effect.promise(() => closed.json())).toMatchObject({
        error: { type: "invalid_request_error" },
      });
      expect(sent).toHaveLength(1);
    });
  });
});
