import * as AI from "@alchemy.run/ai";
import { SandboxError } from "@alchemy.run/ai/Sandbox";
import {
  CodingTools,
  Contracts,
  Harness,
  controls,
  open,
  HarnessLive,
  harness,
  configuredModel,
  nativeModel,
  type SessionMetric,
} from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { sqlHost, Storage } from "@alchemy.run/nanocode/Runtime";
import { test, expect, describe } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { bytesToBase64 } from "alchemy/Util/base64";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { report } from "./fixtures/Pdf.ts";

const MiB = 1024 * 1024;
/** The report, padded to `size` bytes. A reader ignores what follows a PDF's end. */
const padded = (size: number) => {
  const data = new Uint8Array(size);
  data.set(report);
  return data;
};
const pdfOf = (data: Uint8Array, fileName?: string) => ({
  mediaType: "application/pdf" as const,
  data,
  fileName,
});

class Direct extends AI.Model<Direct>()("direct") {}
class Agent extends (AI.Process<Agent>()("Native", {
  description: "Test native dispatch.",
})`Answer simply.`) {}

const messages = (tool?: string, input = {}) => [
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
  {
    type: "content_block_start",
    index: 0,
    content_block: tool
      ? { type: "tool_use", id: "toolu_lookup", name: tool, input: {} }
      : { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: tool
      ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
      : { type: "text_delta", text: "Hello" },
  },
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason: tool ? "tool_use" : "end_turn" },
    usage: { output_tokens: 1 },
  },
  { type: "message_stop" },
];
const claude = messages();
const stream = (frames: readonly object[]) =>
  new Response(
    frames
      .map(
        (frame) =>
          ("type" in frame ? "event: " + frame.type + "\n" : "") +
          "data: " +
          JSON.stringify(frame) +
          "\n\n",
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const item = {
  id: "msg_1",
  role: "assistant",
  type: "message",
  content: [{ type: "output_text", text: "Hello" }],
  status: "completed",
};
const codex = [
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
];
const gemini = [
  {
    candidates: [{ content: { parts: [{ text: "Hello" }], role: "model" }, finishReason: "STOP" }],
    usageMetadata: { candidatesTokenCount: 1, promptTokenCount: 1, totalTokenCount: 2 },
  },
];

describe("Native AI.Process", { tags: ["unit", "provider:nanocode"] }, () => {
  test.live("gate storage refuses queued edits and exports branch lineage without turns", () =>
    Effect.gen(function* () {
      const scope = "scope";
      const source = Contracts.sessionUuid();
      let submitted = "";
      const runtime = yield* open(
        {
          scope,
          session_id: source,
          provider: "claude",
          model: "claude-haiku-5-5",
          endpoint: "https://api.anthropic.com",
          subscription: false,
          claude_orchestration: "direct",
        },
        {
          dispatch: async (req) => {
            submitted =
              req.body instanceof Uint8Array
                ? new TextDecoder().decode(req.body)
                : await new Response(req.body).text();
            return stream(claude);
          },
        },
      );
      const session = controls(runtime);
      const input = { request_id: "queued", prompt: "queued-original-marker", metadata: {} };
      yield* session.submit(scope, input);
      const refusal = yield* Effect.flip(
        session.replaceQueued(scope, input.request_id, "edit", "queued-replacement-marker"),
      );
      expect(refusal.message).toContain("a minimum write set session keeps no queued edits");
      expect((yield* session.drive(input.request_id)).finished?.report.status).toBe("completed");
      expect(submitted).toContain("queued-original-marker");
      expect(submitted).not.toContain("queued-replacement-marker");
      expect(yield* session.snapshot()).toEqual({ snapshot: true });
      const exported = yield* session.exportBranch(source, "latest");
      expect(exported.turns).toBe(0);
      expect(exported.boundary.source_session_id).toBe(source);
      const target = Contracts.sessionUuid();
      let cursor = yield* session.importBranch(target, exported);
      while (cursor) {
        const page = yield* session.exportPage(source, exported, cursor, 65536);
        cursor = yield* session.importPage(target, exported, page);
      }
      const branch = yield* session.publishBranch(target, exported);
      expect(branch.record.session_id).toBe(target);
      expect(branch.record.branch?.source_session_id).toBe(source);
    }).pipe(Effect.scoped, Effect.provide(SqliteStorage(":memory:"))),
  );

  test.live("a workspace root cannot widen a process's read-only tool selection", () => {
    class Reader extends (AI.Process<Reader>()("Reader", {
      description: "Search the repository.",
    })`Use ${AI.Grep} and ${AI.Read}.`) {}
    const sandboxes = Layer.succeed(AI.Sandboxes, {
      open: () =>
        Effect.succeed({
          exec: () => Effect.die("Unexpected shell command"),
          start: () => Effect.die("Unexpected background command"),
          files: {
            read: (path) => Effect.succeed(new TextEncoder().encode("Contents of " + path)),
            write: () => Effect.die("Unexpected write"),
          },
        }),
      suspend: () => Effect.void,
      remove: () => Effect.void,
    });
    let result = "";
    let calls = 0;
    const model = nativeModel(Direct, {
      provider: "claude",
      model: "claude-haiku-5-5",
      workspace: "/workspace",
      code_mode: false,
      claude_orchestration: "direct",
      web_search: false,
      egress: { type: "direct", apiKey: Redacted.make("test-key") },
      fetch: async (request) => {
        const body = (await request.json()) as {
          tools: { name: string }[];
          messages: unknown;
        };
        expect(body.tools.map((tool) => tool.name).sort()).toEqual(["grep", "read"]);
        if (++calls === 1) return stream(messages("read", { path: "README.md" }));
        result = JSON.stringify(body.messages);
        return stream(claude);
      },
    });
    return Effect.gen(function* () {
      yield* (yield* Reader).get("reader").prompt("Read README.md");
      expect(result).toContain("Contents of README.md");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          HarnessLive,
          CodingTools,
          AI.DefaultModel(Direct),
          RuntimeContext.phantom,
        ).pipe(Layer.provideMerge(Layer.mergeAll(model, sandboxes, SqliteStorage(":memory:")))),
      ),
    );
  });
  for (const [name, provider, id, large] of [
    ["larger than Claude takes", "claude", "claude-haiku-5-5", padded(10 * MiB + 1)],
    ["for Codex", "codex", "gpt-6.1-sol", report],
  ] as const)
    test.live(`a PDF ${name} is read from the session workspace`, () => {
      const written = new Map<string, Uint8Array>();
      const sandboxes = Layer.succeed(AI.Sandboxes, {
        open: () =>
          Effect.succeed({
            exec: () => Effect.die("Unexpected shell command"),
            start: () => Effect.die("Unexpected background command"),
            files: {
              read: () => Effect.die("Unexpected read"),
              write: (path, data) =>
                Effect.sync(() => {
                  written.set(
                    path,
                    typeof data === "string" ? new TextEncoder().encode(data) : data,
                  );
                }),
            },
          }),
        suspend: () => Effect.void,
        remove: () => Effect.void,
      });
      const bodies: string[] = [];
      const model = nativeModel(Direct, {
        provider,
        model: id,
        workspace: "/workspace",
        code_mode: false,
        claude_orchestration: "direct",
        web_search: false,
        egress: { type: "direct", apiKey: Redacted.make("test-key") },
        fetch: async (request) => {
          bodies.push(await request.text());
          return stream(provider === "claude" ? claude : codex);
        },
      });
      return Effect.gen(function* () {
        const session = (yield* Harness({ models: [Direct] })).session("pdf");
        yield* session.prompt("Read the report.", { attachments: [pdfOf(large, "q3 report.pdf")] });
        const [path] = written.keys();
        expect(path).toMatch(/^\/workspace\/uploads\/[0-9a-f]{16}\/q3_report\.pdf$/);
        expect(written.get(path!)).toEqual(large);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toContain(`Attached: ${path} (application/pdf`);
        expect(bodies[0]).not.toContain(bytesToBase64(report).slice(0, 100));

        // An equal name in the same or a later turn keeps every earlier document.
        const revised = padded(large.length + 1);
        yield* session.prompt("Compare them.", {
          requestId: "compare",
          attachments: [pdfOf(large, "q3 report.pdf"), pdfOf(revised, "q3 report.pdf")],
        });
        expect(written.size).toBe(3);
        expect(written.get(path!)).toEqual(large);
        expect([...written.values()].at(-1)).toEqual(revised);
        yield* session.prompt("Compare them.", { requestId: "compare" });
        expect(written.size).toBe(3);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(model, sandboxes, SqliteStorage(":memory:"))),
          ),
        ),
      );
    });
  test.live("Claude reads attached PDFs whole, and other bytes are refused", () => {
    const documents: unknown[] = [];
    const model = nativeModel(Direct, {
      provider: "claude",
      model: "claude-haiku-5-5",
      code_mode: false,
      egress: { type: "direct", apiKey: Redacted.make("test-key") },
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages: { content: string | { type: string; source?: { data: string } }[] }[];
        };
        documents.push(
          body.messages.flatMap(({ content }) =>
            typeof content === "string"
              ? []
              : content.flatMap(({ type, source }) => (type === "document" ? [source!.data] : [])),
          ),
        );
        return stream(claude);
      },
    });
    return Effect.gen(function* () {
      const session = (yield* Harness({ models: [Direct] })).session("whole");
      yield* session.prompt("Read them.", {
        attachments: [1, 2, 3, 4, 5].map((n) => pdfOf(report, `part ${n}.pdf`)),
      });
      expect(documents).toEqual([Array(5).fill(bytesToBase64(report))]);
      const broken = pdfOf(new TextEncoder().encode("not a PDF"));
      const refused = yield* Effect.flip(session.prompt("Read it.", { attachments: [broken] }));
      expect(refused.cause).toMatchObject({ _tag: "UnsupportedAttachment" });
      expect((yield* session.prompt("Go on.")).text).toBe("Hello");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
          Layer.provideMerge(Layer.mergeAll(model, SqliteStorage(":memory:"))),
        ),
      ),
    );
  });
  test.live("Antigravity takes a 20 MiB PDF whole, stored within the host's value limit", () => {
    const data = padded(20 * MiB);
    const limit = 2 * MiB;
    const bounded = Layer.effect(
      Storage,
      Effect.map(Storage, (storage) => ({
        ...storage,
        sql: Effect.map(sqlHost(storage), (sql) => ({
          ...sql,
          value_limit: limit,
          transaction(...args: Parameters<typeof sql.transaction>) {
            for (const [, ...values] of args[2])
              for (const value of values) {
                const size =
                  typeof value === "string"
                    ? Buffer.byteLength(value)
                    : value instanceof ArrayBuffer
                      ? value.byteLength
                      : 0;
                if (size > limit) throw new Error("A value exceeds the storage limit");
              }
            return sql.transaction(...args);
          },
        })),
      })),
    ).pipe(Layer.provide(SqliteStorage(":memory:")));
    let received: string | undefined;
    const model = nativeModel(Direct, {
      provider: "antigravity",
      model: "gemini-3.1-flash-lite",
      egress: { type: "direct", apiKey: Redacted.make("test-key") },
      fetch: async (request) => {
        const { contents } = (await request.json()) as {
          contents: { parts: { inlineData?: { data: string } }[] }[];
        };
        received = contents.flatMap(({ parts }) => parts).find((part) => part.inlineData)
          ?.inlineData!.data;
        return stream(gemini);
      },
    });
    return Effect.gen(function* () {
      const session = (yield* Harness({ models: [Direct] })).session("pdf");
      yield* session.prompt("Read the report.", { attachments: [pdfOf(data, "report.pdf")] });
      expect(received === bytesToBase64(data)).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
          Layer.provideMerge(Layer.mergeAll(model, bounded)),
        ),
      ),
    );
  });
  for (const reason of ["does not fit with their paths", "is not all stored"])
    test.live(`a message that ${reason} leaves none of its PDFs in the workspace`, () => {
      const files = new Set<string>();
      const sandboxes = Layer.succeed(AI.Sandboxes, {
        open: () =>
          Effect.succeed({
            exec: (args) =>
              Effect.sync(() => {
                expect(args.slice(0, 3)).toEqual(["rm", "-f", "--"]);
                files.delete(args[3]!);
                return { stdout: "", stderr: "", exitCode: 0 };
              }),
            start: () => Effect.die("Unexpected background command"),
            files: {
              read: () => Effect.die("Unexpected read"),
              write: (path) =>
                Effect.suspend(() => {
                  files.add(path);
                  return files.size === 2
                    ? Effect.fail(
                        new SandboxError({
                          operation: "writeFile",
                          code: "ENOSPC",
                          message: "disk full",
                        }),
                      )
                    : Effect.void;
                }),
            },
          }),
        suspend: () => Effect.void,
        remove: () => Effect.void,
      });
      const model = nativeModel(Direct, {
        provider: "claude",
        model: "claude-haiku-5-5",
        workspace: "/workspace",
        code_mode: false,
        egress: { type: "direct", apiKey: Redacted.make("test-key") },
        fetch: async () => {
          throw new Error("Unexpected model call");
        },
      });
      const limited = Layer.effect(
        Storage,
        Effect.map(Storage, (storage) => ({
          ...storage,
          sql: Effect.map(sqlHost(storage), (sql) => ({ ...sql, value_limit: 100_000 })),
        })),
      ).pipe(Layer.provide(SqliteStorage(":memory:")));
      const pdf = pdfOf(padded(10 * MiB + 1));
      return Effect.gen(function* () {
        const session = (yield* Harness({ models: [Direct] })).session("refused");
        const refused = yield* Effect.flip(
          session.prompt(reason.endsWith("paths") ? "a".repeat(99_950) : "Read it.", {
            attachments: [pdf, pdf],
          }),
        );
        expect(refused.message).toContain(
          reason.startsWith("does not fit") ? "too large" : "disk full",
        );
        expect([...files]).toEqual([]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(HarnessLive, RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(model, sandboxes, limited)),
          ),
        ),
      );
    });
  test.live("Bedrock uses the regional Messages endpoint and only its configured key", () => {
    const requests: Request[] = [];
    const model = "us.anthropic.claude-sonnet-5-5";
    const live = configuredModel(Direct, {
      provider: "claude",
      model,
      egress: { type: "bedrock", region: "us-east-1" },
      fetch: async (request) => {
        requests.push(request);
        return stream(claude);
      },
    });
    return Effect.gen(function* () {
      const session = (yield* Agent).get("bedrock");
      expect((yield* session.prompt("hello")).text).toBe("Hello");
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect(request.url).toBe(
        "https://bedrock-runtime.us-east-1.amazonaws.com/anthropic/v1/messages",
      );
      expect(request.headers.get("x-api-key")).toBe("bedrock-key");
      expect(request.headers.has("authorization")).toBe(false);
      expect(request.headers.get("anthropic-version")).toBe("2023-06-01");
      expect(request.redirect).toBe("manual");
      expect(yield* Effect.promise(() => request.json())).toMatchObject({ model, stream: true });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
          Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
        ),
      ),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            AWS_BEARER_TOKEN_BEDROCK: "bedrock-key",
            ANTHROPIC_API_KEY: "unrelated",
          }),
        ),
      ),
    );
  });
  test.live(
    "Azure sends the Responses request to the account's deployment with its own key",
    () => {
      const requests: Request[] = [];
      const live = configuredModel(Direct, {
        provider: "codex",
        model: "gpt-6.1-sol",
        egress: {
          type: "azure",
          account: { customSubDomainName: "Acme-AI" },
          deployment: { deploymentName: "chat" },
        },
        fetch: async (request) => {
          requests.push(request);
          return stream(codex);
        },
      });
      return Effect.gen(function* () {
        const session = (yield* Agent).get("azure");
        expect((yield* session.prompt("hello")).text).toBe("Hello");
        expect(requests).toHaveLength(1);
        const request = requests[0]!;
        expect(request.url).toBe("https://acme-ai.openai.azure.com/openai/v1/responses");
        expect(request.headers.get("api-key")).toBe("azure-key");
        expect(request.headers.has("authorization")).toBe(false);
        expect(yield* Effect.promise(() => request.json())).toMatchObject({
          model: "chat",
          stream: true,
        });
        expect(() =>
          nativeModel(Direct, {
            provider: "claude",
            model: "claude-sonnet-4-6",
            egress: {
              type: "azure",
              account: { customSubDomainName: "acme-ai" },
              deployment: { deploymentName: "chat" },
              apiKey: Redacted.make("azure-key"),
            },
          }),
        ).toThrow("Azure OpenAI requires a model on the Responses API");
        expect(() =>
          nativeModel(Direct, {
            provider: "codex",
            model: "gpt-6.1-sol",
            egress: {
              type: "azure",
              account: { customSubDomainName: "acme-ai" },
              deployment: { deploymentName: " " },
              apiKey: Redacted.make("azure-key"),
            },
          }),
        ).toThrow("Azure OpenAI requires a deployment name");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
            Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
          ),
        ),
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              AZURE_OPENAI_API_KEY: "azure-key",
              OPENAI_API_KEY: "unrelated",
            }),
          ),
        ),
      );
    },
  );
  for (const [provider, model, origin, header, frames] of [
    ["claude", "claude-sonnet-4-6", "https://api.anthropic.com", "x-api-key", claude],
    ["pi", "claude-haiku-5-5", "https://api.anthropic.com", "x-api-key", claude],
    ["codex", "gpt-6.1-sol", "https://api.openai.com", "authorization", codex],
    [
      "antigravity",
      "gemini-4-neon",
      "https://generativelanguage.googleapis.com",
      "x-goog-api-key",
      gemini,
    ],
  ] as const) {
    test.live(
      provider + " uses its native request format and authenticates at dispatch",
      () => {
        const requests: Request[] = [];
        let body = "";
        const live = nativeModel(Direct, {
          provider,
          model,
          egress: { type: "direct", apiKey: Redacted.make("test-key") },
          fetch: async (request) => {
            requests.push(request);
            body = await request.text();
            return stream(frames);
          },
        });
        return Effect.gen(function* () {
          const session = (yield* Agent).get("one");
          const ask = session.prompt("hi", { requestId: "initial" });
          expect((yield* ask).text).toBe("Hello");
          expect(requests).toHaveLength(1);
          const [request] = requests;
          const url = new URL(request!.url);
          expect(url.origin).toBe(origin);
          const payload = JSON.parse(body);
          if (provider === "antigravity") {
            expect(url.pathname).toBe("/v1beta/models/" + model + ":streamGenerateContent");
            expect(payload.contents.at(-1).role).toBe("user");
          } else {
            expect(url.pathname).toBe(provider === "codex" ? "/v1/responses" : "/v1/messages");
            expect(payload.model).toBe(model);
            if (provider === "claude") {
              expect(payload.messages.map((m: { role: string }) => m.role)).toEqual(["user"]);
              expect(JSON.stringify(payload.system)).toContain("# Environment");
              expect(request!.headers.get("anthropic-beta")).not.toContain(
                "mid-conversation-system",
              );
            }
            const messages = provider === "codex" ? payload.input : payload.messages;
            expect(messages.some((message: { role: string }) => message.role === "user")).toBe(
              true,
            );
          }
          expect(request!.headers.get(header)).toBe(
            header === "authorization" ? "Bearer test-key" : "test-key",
          );
          expect(request!.redirect).toBe("manual");
          expect(body).not.toContain("test-key");
        }).pipe(
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
              Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
            ),
          ),
        );
      },
      { timeout: 10000 },
    );
  }
  for (const failing of [false, true])
    test.live(
      `a Pi transcript keeps the ${failing ? "error" : "output"} of a tool`,
      () => {
        const lookup = AI.Tool(
          "lookup",
          {
            description: "Look up a record.",
            parameters: Schema.Struct({}),
            success: Schema.String,
            failure: Schema.String,
          },
          () => (failing ? Effect.fail("no such record") : Effect.succeed("found-record")),
        );
        class Clerk extends AI.Process<Clerk>()("Clerk", {}) {}
        let asked = 0;
        const live = nativeModel(Direct, {
          provider: "pi",
          model: "claude-haiku-5-5",
          egress: { type: "direct", apiKey: Redacted.make("test-key") },
          fetch: async () => stream(asked++ === 0 ? messages("lookup") : claude),
        });
        return Effect.gen(function* () {
          const session = (yield* Clerk).get("one");
          expect((yield* session.prompt("Look it up.")).text).toBe("Hello");
          const { items } = yield* session.history();
          expect(items.flatMap(({ item }) => (item.type === "tool" ? [item] : []))).toEqual([
            {
              type: "tool",
              callId: "toolu_lookup",
              name: "lookup",
              isError: failing,
              output: expect.stringContaining(failing ? "no such record" : "found-record"),
            },
          ]);
        }).pipe(
          Effect.provide(
            Clerk.toLayer({ description: "Look things up." })`Use ${lookup}.`.pipe(
              Layer.provideMerge(
                Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom),
              ),
              Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
            ),
          ),
        );
      },
      { timeout: 10000 },
    );
  test.live(
    "native MCP discovery and execution keep the server and model credentials separate",
    () => {
      const url = "https://catalog.example/mcp";
      const catalogs = new Map<string, string>();
      let identity: string | undefined;
      const methods: string[] = [];
      const metrics: SessionMetric[] = [];
      const tool = Promise.withResolvers<void>();
      const end = Promise.withResolvers<void>();
      const live = nativeModel(Direct, {
        provider: "claude",
        model: "claude-haiku-5-5",
        code_mode: false,
        claude_orchestration: "direct",
        services: (session) => {
          identity = session.name;
          return {
            mcp: {
              store: {
                get: async (key) => catalogs.get(key),
                put: async (key, value) => {
                  catalogs.set(key, value);
                },
              },
            },
          };
        },
        mcp_servers: [{ name: "catalog", url, bearer_token: "catalog-key" }],
        egress: { type: "direct", apiKey: Redacted.make("model-key") },
        fetch: async (request) => {
          if (request.url === url) {
            const body = (await request.json()) as {
              id?: number | string;
              method: string;
              params: { protocolVersion: string };
            };
            expect(request.headers.get("authorization")).toBe("Bearer catalog-key");
            expect(request.headers.has("x-api-key")).toBe(false);
            expect(request.redirect).toBe("manual");
            methods.push(body.method);
            if (body.method === "tools/call") await tool.promise;
            const result =
              body.method === "initialize"
                ? {
                    protocolVersion: body.params.protocolVersion,
                    serverInfo: { name: "catalog", version: "1" },
                    capabilities: { tools: {} },
                  }
                : body.method === "tools/list"
                  ? {
                      tools: [
                        {
                          name: "lookup",
                          description: "Look up a record.",
                          inputSchema: { type: "object", properties: {} },
                        },
                      ],
                    }
                  : { content: [{ type: "text", text: "found-record" }] };
            return Response.json({ jsonrpc: "2.0", id: body.id, result });
          }
          expect(request.headers.get("x-api-key")).toBe("model-key");
          expect(request.headers.has("authorization")).toBe(false);
          const body = (await request.json()) as { tools: unknown; messages: unknown };
          const done = methods.includes("tools/call");
          if (done) expect(JSON.stringify(body.messages)).toContain("found-record");
          else
            expect(body.tools).toContainEqual(
              expect.objectContaining({ name: "mcp__catalog__lookup" }),
            );
          if (!done) return stream(messages("mcp__catalog__lookup"));
          return new Response(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(await stream(claude.slice(0, 3)).bytes());
                await end.promise;
                controller.enqueue(await stream(claude.slice(3)).bytes());
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
      return Effect.gen(function* () {
        const session = (yield* Agent).get("catalog");
        yield* session.send("Look up the record.", { requestId: "lookup" });
        const started = yield* session.events().pipe(
          Stream.filter(
            (e) => e.type === "live" && e.tools.some((t) => t.status === "in_progress"),
          ),
          Stream.runHead,
        );
        expect(started).toMatchObject({ value: { tools: [{ name: "mcp__catalog__lookup" }] } });
        tool.resolve();
        const item = yield* session.events().pipe(
          Stream.filter((e) => e.type === "item" && e.item.type === "tool"),
          Stream.runHead,
        );
        expect(item).toMatchObject({
          value: {
            seq: 3,
            item: { isError: false, output: expect.stringContaining("found-record") },
          },
        });
        const partial = yield* session.events().pipe(
          Stream.filter((e) => e.type === "live" && e.text === "Hello"),
          Stream.runHead,
        );
        expect(partial._tag).toBe("Some");
        end.resolve();
        const next = yield* session.events({ after: 3 }).pipe(
          Stream.filter((e) => e.type === "item"),
          Stream.runHead,
        );
        expect(next).toMatchObject({
          value: { seq: 4, item: { type: "assistant", text: "Hello" } },
        });
        expect((yield* session.prompt("Look up the record.", { requestId: "lookup" })).text).toBe(
          "Hello",
        );
        expect(metrics.find((e) => e.type === "turn")?.firstTextMs).toBeDefined();
        expect(methods).toEqual(["initialize", "tools/list", "tools/call"]);
        expect(identity).toContain("catalog");
        expect([...catalogs.values()].some((value) => value.includes("lookup"))).toBe(true);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            tool.resolve();
            end.resolve();
          }),
        ),
        Effect.provide(
          Layer.mergeAll(
            harness({ onMetric: (event) => metrics.push(event) }),
            AI.DefaultModel(Direct),
            RuntimeContext.phantom,
          ).pipe(Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:")))),
        ),
      );
    },
    { timeout: 10000 },
  );
  test.live(
    "a terminal model error never dispatches again on read or on request replay",
    () => {
      let calls = 0;
      const model = nativeModel(Direct, {
        provider: "claude",
        model: "claude-sonnet-5-5",
        dispatch: async () =>
          ++calls === 1
            ? Response.json(
                {
                  type: "error",
                  error: { type: "invalid_request_error", message: "Invalid input" },
                },
                { status: 400 },
              )
            : stream(claude),
      });
      const live = Layer.mergeAll(
        HarnessLive,
        AI.DefaultModel(Direct),
        RuntimeContext.phantom,
      ).pipe(Layer.provideMerge(Layer.mergeAll(model, SqliteStorage(":memory:"))));
      return Effect.gen(function* () {
        const session = (yield* Agent).get("terminal");
        const rejected = session.prompt("bad", { requestId: "rejected" });
        yield* Effect.flip(rejected);
        expect(yield* session.status).toMatchObject({ status: "idle", stopReason: "error" });
        yield* session.history();
        yield* session.events().pipe(Stream.runHead);
        yield* Effect.flip(rejected);
        expect(calls).toBe(1);
        expect((yield* session.prompt("good")).text).toBe("Hello");
        expect(calls).toBe(2);
      }).pipe(Effect.provide(live));
    },
    { timeout: 15000 },
  );
  test.live(
    "a rejected backend switch leaves the original queue and transcript usable",
    () => {
      class Other extends AI.Model<Other>()("other") {}
      class Multi extends (AI.Process<Multi>()("Multi", {
        description: "Test model choice.",
      })`You may use ${Other}.`) {}
      const original = nativeModel(Direct, {
        provider: "claude",
        model: "claude-haiku-5-5",
        dispatch: async (request) => {
          await new Response(
            request.body instanceof Uint8Array ? request.body.slice() : request.body,
          ).text();
          return stream(claude);
        },
      });
      const other = nativeModel(Other, {
        provider: "codex",
        model: "gpt-6.1-sol",
        dispatch: async () => {
          throw new Error("Unexpected dispatch");
        },
      });
      const live = Layer.mergeAll(
        HarnessLive,
        AI.DefaultModel(Direct),
        RuntimeContext.phantom,
      ).pipe(Layer.provideMerge(Layer.mergeAll(original, other, SqliteStorage(":memory:"))));
      return Effect.gen(function* () {
        const session = (yield* Multi).get("one");
        yield* session.prompt("first");
        const error = yield* Effect.flip(session.send("switch", { model: Other }));
        expect(error.message).toContain("new session key");
        expect((yield* session.prompt("next")).text).toBe("Hello");
        expect((yield* session.history()).items).toHaveLength(4);
      }).pipe(Effect.provide(live));
    },
    { timeout: 10000 },
  );
});
