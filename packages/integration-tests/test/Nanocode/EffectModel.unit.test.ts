import * as AI from "@alchemy.run/ai";
import { WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import { Contracts } from "@alchemy.run/nanocode";
import { AgentSessions } from "@alchemy.run/nanocode/Cloudflare/AgentSessions";
import { makeToolService } from "@alchemy.run/nanocode/Cloudflare/ToolWorker";
import { describe, expect, test } from "@alchemy.run/test";
import * as RequestContext from "alchemy/RequestContext";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  AiError,
  type LanguageModel,
  type Prompt,
  type Response as AiResponse,
  Tool,
} from "effect/ai";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { report, reportBase64 } from "./fixtures/Pdf.ts";
import { Vision, vision, draw, usage } from "./fixtures/Vision.ts";

class Owner extends RequestContext.make<Owner>()("Notes/Owner", Schema.String) {}
class Notes extends AI.Process<Notes>()("Notes", { as: [Owner] }) {}
class Gpt extends AI.Model<Gpt>()("gpt-5") {}
const options = { main: import.meta.url, token: Redacted.make("test") };
const actor = { [Owner.key]: "ada" };
const namespace = {
  getByName: () => ({ alchemyActor: async () => actor }),
};
const dispatch = (
  path: string,
  body?: string,
  endpoint = "https://api.anthropic.com/v1/messages",
) =>
  Request.fromWeb(
    new globalThis.Request("https://tools/" + path, {
      method: body === undefined ? "GET" : "POST",
      body,
      headers: {
        "x-nanocode-model": JSON.stringify({
          endpoint,
          authority: { account_id: "account", session_name: "Notes/one", session_id: "one" },
        }),
      },
    }),
  );

const forwarding = (live: Layer.Layer<Gpt>, env: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const { declaration } = AgentSessions(
      "NotesAgent",
      Notes.toLayer({ description: "Notes" })`Take notes.`,
      { ...options, provider: "effect", model: Gpt },
      live,
    );
    const service = yield* makeToolService([], { declaration }, live).pipe(
      Effect.provideService(WorkerEnvironment, { [declaration!.binding]: namespace, ...env }),
    );
    const send = (path: string, body?: string) =>
      service.fetch.pipe(
        Effect.provideService(Request.HttpServerRequest, dispatch(path, body)),
        Effect.map((response) => Response.toWeb(response)),
      );
    const catalog = yield* send("declaration");
    const { limits } = (yield* Effect.promise(() => catalog.json())) as {
      limits: Record<string, unknown>;
    };
    return { send, model: Object.keys(limits)[0]! };
  });

/** The PdfPages Worker at its service binding: answers every PDF with `status` and `body`. */
const converter = (status: number, body: object) => {
  const calls: { url: string; bytes: number }[] = [];
  const fetch = (url: string, init: { body: Uint8Array }) => {
    calls.push({ url, bytes: init.body.length });
    return Promise.resolve(globalThis.Response.json(body, { status }));
  };
  return { calls, env: { NANOCODE_PDF: { fetch } } };
};
/** Two pages, the first `images` of them with an image. */
const pages = (images: number) => ({
  pageCount: 2,
  pages: [
    { text: "Revenue: 4,210,000 SEK", ...(images > 0 ? { image: "cGFnZTE=" } : {}) },
    { text: "Invoice 2026-1187 is overdue", ...(images > 1 ? { image: "cGFnZTI=" } : {}) },
  ],
});
const notice = (reason: string) => `[PDF omitted. This model does not accept PDFs: ${reason}.]`;

const document = {
  type: "document",
  source: { type: "base64", media_type: "application/pdf", data: reportBase64 },
  title: "q3.pdf",
};

describe("Split model forwarding", { tags: ["unit", "provider:nanocode"] }, () => {
  const cases = [
    {
      name: "forwards a PDF document in a message and a tool result as Effect file parts",
      options: { pdfs: true, images: true },
      converter: undefined,
      notice: undefined,
    },
    {
      name: "tells a model without pdfs that no converter is bound",
      options: { pdfs: false, images: true },
      converter: undefined,
      notice: "no PDF converter is bound to this agent",
    },
    {
      name: "sends a model without pdfs each page as text and a PNG",
      options: { pdfs: false, images: true },
      converter: converter(200, pages(2)),
      notice: undefined,
      follows: "each page follows as text and an image.",
      images: ["cGFnZTE=", "cGFnZTI="],
    },
    {
      name: "tells a model without pdfs which pages of a long PDF have no image",
      options: { pdfs: false, images: true },
      converter: converter(200, pages(1)),
      notice: undefined,
      follows:
        "each page follows as text, and the first 1 also as an image. The images of the others are omitted.",
      images: ["cGFnZTE="],
    },
    {
      name: "sends a text-only model without pdfs the text of each page",
      options: { pdfs: false, images: false },
      converter: converter(200, pages(0)),
      notice: undefined,
      follows: "the text of each page follows.",
      images: [],
    },
    {
      name: "tells a model without pdfs why its PDF could not be converted",
      options: { pdfs: false, images: true },
      converter: converter(400, { error: "unreadable PDF: Unknown error" }),
      notice: "unreadable PDF: Unknown error",
    },
  ];
  for (const { name, options, converter: bound, notice: reason, follows, images } of cases)
    test.effect(name, () =>
      Effect.gen(function* () {
        const prompts: Prompt.Prompt[] = [];
        const model = yield* Effect.gen(function* () {
          return yield* Vision;
        }).pipe(
          Effect.provide(
            vision((request) => {
              prompts.push(request.prompt);
              return draw(request);
            }, options),
          ),
        );
        const { send, model: wired } = yield* forwarding(Layer.succeed(Gpt, model), bound?.env);
        const response = yield* send(
          "model",
          JSON.stringify({
            model: wired,
            messages: [
              { role: "user", content: [{ type: "text", text: "Read it." }, document] },
              {
                role: "assistant",
                content: [{ type: "tool_use", id: "toolu_read", name: "read", input: {} }],
              },
              {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "toolu_read", content: [document] }],
              },
            ],
          }),
        );
        expect(response.status).toBe(200);
        yield* Effect.promise(() => response.text());
        const parts = prompts[0]!.content.flatMap((message) =>
          message.role === "user" ? message.content : [],
        );
        const files = parts.filter((part) => part.type === "file");
        const texts = parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
        if (options.pdfs) {
          expect(files).toHaveLength(2);
          for (const file of files)
            expect(file).toMatchObject({
              mediaType: "application/pdf",
              data: reportBase64,
              fileName: "q3.pdf",
            });
          return;
        }
        expect(bound?.calls ?? []).toEqual(
          Array(bound ? 2 : 0).fill({
            url: "https://pdf-pages/" + (options.images ? "?images=1" : ""),
            bytes: report.length,
          }),
        );
        if (reason) {
          expect(files).toHaveLength(0);
          expect(texts.filter((text) => text === notice(reason))).toHaveLength(2);
          return;
        }
        expect(files.map((file) => [file.mediaType, file.data])).toEqual(
          [...images!, ...images!].map((data) => ["image/png", data]),
        );
        expect(texts).toContain("--- Page 1 ---\nRevenue: 4,210,000 SEK");
        expect(texts).toContain("--- Page 2 ---\nInvoice 2026-1187 is overdue");
        expect(texts).toContain(
          `[q3.pdf: 2 pages. This model does not accept PDFs, so ${follows}]`,
        );
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

  const failure = (reason: AiError.AiErrorReason) =>
    AiError.make({ module: "OpenAiLanguageModel", method: "streamText", reason });
  const errors = [
    {
      name: "fails the turn with an invalid_request_error when the model rejects the request",
      reason: new AiError.InvalidRequestError({
        description: "Invalid schema for function 'Bash'",
      }),
      kind: "invalid_request_error",
    },
    {
      name: "reports a rate limit as a retryable rate_limit_error",
      reason: new AiError.RateLimitError({}),
      kind: "rate_limit_error",
    },
    {
      name: "reports a provider failure as a retryable api_error",
      reason: new AiError.InternalProviderError({ description: "upstream 503" }),
      kind: "api_error",
    },
  ];
  for (const { name, reason, kind } of errors)
    test.effect(name, () =>
      Effect.gen(function* () {
        const model = yield* Vision;
        const { send, model: wired } = yield* forwarding(Layer.succeed(Gpt, model));
        const response = yield* send(
          "model",
          JSON.stringify({ model: wired, messages: [{ role: "user", content: "hello" }] }),
        );
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.text());
        const frames = body.split("\n\n").filter(Boolean);
        expect(frames.at(-1)).toBe(
          "event: error\ndata: " +
            JSON.stringify({
              type: "error",
              error: { type: kind, message: failure(reason).message },
            }),
        );
        expect(body).not.toContain("event: message_stop");
      }).pipe(Effect.provide([vision(() => Stream.fail(failure(reason))), RuntimeContext.phantom])),
    );

  for (const [reason, kind] of [
    ["content-filter", "invalid_request_error"],
    ["error", "api_error"],
  ] as const)
    test.effect(`an answer cut short by ${reason} fails the turn instead of ending it`, () =>
      Effect.gen(function* () {
        const { send, model } = yield* forwarding(Layer.succeed(Gpt, yield* Vision));
        const response = yield* send(
          "model",
          JSON.stringify({ model, messages: [{ role: "user", content: "hello" }] }),
        );
        const body = yield* Effect.promise(() => response.text());
        expect(body).toContain("Half an ans");
        expect(body.split("\n\n").filter(Boolean).at(-1)).toContain(
          `event: error\ndata: {"type":"error","error":{"type":"${kind}"`,
        );
        expect(body).not.toContain("event: message_stop");
      }).pipe(
        Effect.provide([
          vision(() =>
            Stream.make<Array<AiResponse.StreamPartEncoded>>(
              { type: "text-start", id: "answer" },
              { type: "text-delta", id: "answer", delta: "Half an ans" },
              { type: "finish", reason, usage },
            ),
          ),
          RuntimeContext.phantom,
        ]),
      ),
    );

  const partial: Record<string, AiResponse.StreamPartEncoded[]> = {
    "partial text": [
      { type: "text-start", id: "answer" },
      { type: "text-delta", id: "answer", delta: "Half an ans" },
    ],
    "a tool call": [{ type: "tool-call", id: "call", name: "Bash", params: {} }],
    nothing: [],
  };
  for (const [name, parts] of Object.entries(partial))
    test.effect(`a stream that ends after ${name}, without a finish, fails the turn`, () =>
      Effect.gen(function* () {
        const { send, model } = yield* forwarding(Layer.succeed(Gpt, yield* Vision));
        const response = yield* send(
          "model",
          JSON.stringify({
            model,
            tools: [{ name: "Bash", input_schema: { type: "object" } }],
            messages: [{ role: "user", content: "hello" }],
          }),
        );
        const body = yield* Effect.promise(() => response.text());
        const last = body.split("\n\n").filter(Boolean).at(-1);
        expect(last).toContain('event: error\ndata: {"type":"error","error":{"type":"api_error"');
        expect(last).toContain("without a finish part");
        expect(body).not.toContain("event: message_stop");
      }).pipe(Effect.provide([vision(() => Stream.fromIterable(parts)), RuntimeContext.phantom])),
    );

  test.effect("offers Nanocode's tools to the model without strict schemas", () =>
    Effect.gen(function* () {
      const tools: LanguageModel.ProviderOptions["tools"][] = [];
      const model = yield* Effect.gen(function* () {
        return yield* Vision;
      }).pipe(
        Effect.provide(
          vision((request) => {
            tools.push(request.tools);
            return draw(request);
          }),
        ),
      );
      const { send, model: wired } = yield* forwarding(Layer.succeed(Gpt, model));
      const response = yield* send(
        "model",
        JSON.stringify({
          model: wired,
          tools: [
            {
              name: "Bash",
              input_schema: {
                type: "object",
                properties: { command: { type: "string" }, timeout: { type: "number" } },
                required: ["command"],
              },
            },
          ],
          messages: [{ role: "user", content: "hello" }],
        }),
      );
      yield* Effect.promise(() => response.text());
      expect(tools[0]!.map((tool) => [tool.name, Tool.getStrictMode(tool)])).toEqual([
        ["Bash", false],
      ]);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );

  test.effect(
    "streams an OpenAI-named Effect model through its round middleware as the session owner",
    () =>
      Effect.gen(function* () {
        const original = yield* Vision;
        let rounds = 0;
        const live = Layer.succeed(Gpt, {
          ...original,
          round: (as) => (effect) => {
            expect(as).toEqual(actor);
            rounds++;
            return original.round(as)(effect);
          },
        });
        const { declaration } = AgentSessions(
          "NotesAgent",
          Notes.toLayer({ description: "Notes" })`Take notes.`,
          { ...options, provider: "effect", model: Gpt },
          live,
        );
        const service = yield* makeToolService([], { declaration }, live).pipe(
          Effect.provideService(WorkerEnvironment, { [declaration!.binding]: namespace }),
        );
        const send = (path: string, body?: string) =>
          service.fetch.pipe(
            Effect.provideService(Request.HttpServerRequest, dispatch(path, body)),
            Effect.map((response) => Response.toWeb(response)),
          );
        const catalog = yield* send("declaration");
        const { limits } = (yield* Effect.promise(() => catalog.json())) as {
          limits: Record<string, unknown>;
        };
        const [model] = Object.keys(limits);
        expect(Contracts.wireProvider("claude", model)).toBe("claude");
        const response = yield* send(
          "model",
          JSON.stringify({ model, messages: [{ role: "user", content: "hello" }] }),
        );
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.text());
        expect(body).toContain('"model":"' + model + '"');
        expect(body).toContain("event: message_stop");
        expect((yield* send("model", "{")).status).toBe(400);
        expect(
          (yield* send("model", JSON.stringify({ model: "other", messages: [] }))).status,
        ).toBe(400);
        expect((yield* send("warm")).status).toBe(204);
        expect((yield* send("socket")).status).toBe(426);
        expect(rounds).toBe(1);
      }).pipe(Effect.provide([vision(draw), RuntimeContext.phantom])),
  );

  test.effect("selects Gemini by endpoint for requests without a model field", () =>
    Effect.gen(function* () {
      class Flash extends AI.Model<Flash>()("gemini-flash") {}
      class Pro extends AI.Model<Pro>()("gemini-pro") {}
      const { declaration } = AgentSessions(
        "NotesAgent",
        Notes.toLayer({ description: "Notes" })`Take notes with ${Pro}.`,
        { ...options, provider: "antigravity", model: Flash },
        Layer.empty,
      );
      const service = yield* makeToolService([], { declaration }, Layer.empty).pipe(
        Effect.provideService(WorkerEnvironment, {
          [declaration!.binding]: namespace,
          MODEL_EGRESS: { fetch: async () => new globalThis.Response(null, { status: 204 }) },
        }),
      );
      const send = (model: string) =>
        service.fetch.pipe(
          Effect.provideService(
            Request.HttpServerRequest,
            dispatch(
              "model",
              "{}",
              "https://generativelanguage.googleapis.com/v1beta/models/" +
                model +
                ":streamGenerateContent",
            ),
          ),
        );
      expect((yield* send(Pro.modelName)).status).toBe(204);
      expect((yield* send("unknown")).status).toBe(403);
    }).pipe(Effect.provide(RuntimeContext.phantom)),
  );
});
