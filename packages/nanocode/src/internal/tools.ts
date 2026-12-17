import { CodeModeConvention, renderEvaluation, isCodeMode } from "@alchemy.run/ai/CodeMode";
import type { DeclaredTool } from "@alchemy.run/ai/Declarations";
import { grantsOf, type LiveTool, type SessionGrants } from "@alchemy.run/ai/Harness";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import {
  Sandbox,
  SandboxError,
  sandboxOf,
  granting,
  type Sandboxes,
} from "@alchemy.run/ai/Sandbox";
import {
  isTool,
  isToolGroup,
  isToolTag,
  ToolCall,
  type ToolSpec,
  type ToolHandler,
  type ToolTagService,
  parametersJsonSchema,
  callTool,
} from "@alchemy.run/ai/Tool";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { bytesToBase64 } from "alchemy/Util/base64";
import { McpClient } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

interface Image {
  type: "input_image";
  image_url: string;
  detail: "auto";
}

interface ToolOutput {
  text: string;
  structured?: unknown;
  images?: Image[];
}

interface Tool {
  namespace?: string;
  declaration: DeclaredTool;
  spec: Contracts.HostTool;
  call: (
    input: unknown,
    id: string,
    signal: AbortSignal,
  ) => Effect.Effect<ToolOutput, unknown, RuntimeContext>;
}

const resolve = Effect.fn(function* (
  ref: unknown,
  session: string,
  sandbox: Sandbox["Service"],
): Effect.fn.Return<readonly Tool[], unknown, RuntimeContext> {
  if (isMcpServer(ref)) {
    const { client } = yield* ref;
    const listed = yield* McpClient.McpClient.use((mcp) => mcp.listTools()).pipe(
      Effect.provide(client),
    );
    return listed.map((t): Tool => {
      const spec = {
        name: ref.serverName + "_" + t.name,
        parameters: t.inputSchema,
        description: t.description ?? t.name,
      };
      return {
        spec: { ...spec, effect: "external", content: true },
        namespace: ref.serverName,
        declaration: {
          ...spec,
          name: t.name,
          callAs: spec.name,
          success: t.outputSchema,
        },
        call: (input, callId) =>
          Effect.gen(function* () {
            const result = yield* (yield* McpClient.McpClient).callTool({
              tool: t,
              arguments: input as Record<string, unknown>,
            });
            const images: Image[] = [];
            const parts: string[] = [];
            for (const block of result.content) {
              if (block.type === "image") {
                images.push({
                  type: "input_image",
                  image_url: "data:" + block.mimeType + ";base64," + bytesToBase64(block.data),
                  detail: "auto",
                });
              } else parts.push(block.type === "text" ? block.text : JSON.stringify(block));
            }
            const text = parts.join("\n");
            const structured = result.structuredContent;
            const output = !text && structured !== undefined ? JSON.stringify(structured) : text;
            if (result.isError) return yield* failure(output);
            return { text: output, structured, images };
          }).pipe(
            Effect.provide(client),
            Effect.provideService(ToolCall, { conversationId: session, callId }),
          ),
      };
    });
  }
  let spec: ToolSpec;
  let handler: ToolHandler<ToolSpec>;
  if (isToolTag(ref)) {
    const impl = yield* Effect.service(ref as unknown as Context.Key<never, ToolTagService>);
    if (impl.kind !== "tool")
      return yield* failure("Cannot use " + impl.engine + " tools on Nanocode");
    ({ spec, handler } = impl);
  } else if (isTool(ref)) {
    spec = ref.spec;
    handler =
      "handler" in ref
        ? ref.handler
        : yield* (
            ref.impl ?? Effect.service(ref as unknown as Context.Key<never, ToolHandler<ToolSpec>>)
          );
  } else return yield* failure("Unsupported Nanocode tool");
  return [
    {
      declaration: { name: ref.toolName, ...spec },
      spec: {
        name: ref.toolName,
        description: spec.description,
        parameters: { ...parametersJsonSchema(spec) },
        effect: spec.replay === "safe" ? "idempotent" : "external",
      },
      call: (input, callId) =>
        Effect.gen(function* () {
          const call = callTool(spec, handler, input).pipe(
            Effect.provideService(ToolCall, { conversationId: session, callId }),
          );
          const result = yield* Effect.provideService(call, Sandbox, sandbox);
          if (result.isError) return yield* failure(result.text);
          return result;
        }),
    },
  ];
});

const flatten = (ref: unknown): unknown[] =>
  isToolGroup(ref) ? ref.tools.flatMap(flatten) : [ref];

export const toolset = Effect.fn(function* (
  refs: readonly unknown[],
  session: string,
  key: string,
  sandboxes: Sandboxes["Service"] | undefined,
  grants: readonly SessionGrants[],
  progress: (tool: LiveTool) => void,
) {
  const context = yield* Effect.context<RuntimeContext>();
  const open = yield* Effect.cached(
    Effect.gen(function* () {
      if (!sandboxes) return yield* Effect.fail("Provide AI.Sandboxes to use this tool");
      return sandboxOf(yield* sandboxes.open(key));
    }).pipe(
      Effect.provideContext(context),
      Effect.mapError(
        (cause) => new SandboxError({ operation: "open", code: "unknown", message: String(cause) }),
      ),
    ),
  );
  const sandbox = granting(
    {
      exec: (cmd, options) => Effect.flatMap(open, (s) => s.exec(cmd, options)),
      readFile: (path) => Effect.flatMap(open, (s) => s.readFile(path)),
      readTextFile: (path) => Effect.flatMap(open, (s) => s.readTextFile(path)),
      writeFile: (path, data) => Effect.flatMap(open, (s) => s.writeFile(path, data)),
    },
    grantsOf(grants, session),
  );
  const list = refs.flatMap(flatten);
  const resolveAll = (entries: unknown[]) =>
    Effect.map(
      Effect.forEach([...new Set(entries)], (ref) => resolve(ref, session, sandbox)),
      (groups) => groups.flat(),
    );
  const direct = yield* resolveAll(list.filter((ref) => !isCodeMode(ref)));
  const grouped = yield* resolveAll(
    list.filter(isCodeMode).flatMap((group) => group.tools.flatMap(flatten)),
  );
  if (grouped.length) direct.push(yield* codeMode(grouped));
  const handlers = new Map(direct.map((tool) => [tool.spec.name, tool]));
  if (handlers.size !== direct.length) return yield* failure("Duplicate Nanocode tool name");
  const run = Effect.runPromiseWith(context);
  const tools: NonNullable<Contracts.RuntimeOptions["tools"]> = {
    async call(name, input, signal, { call_id: callId }) {
      signal.throwIfAborted();
      const handler = handlers.get(name);
      if (!handler) throw new Error("Unknown tool " + name);
      const event = { callId, name, input };
      progress({ ...event, status: "in_progress" });
      try {
        const { text, images, structured } = await run(handler.call(input, callId, signal), {
          signal,
        });
        progress({ ...event, status: "completed", output: text.slice(-4096) });
        if (handler.spec.content && (images?.length || structured !== undefined)) {
          return {
            content: [...(text ? [{ type: "input_text", text }] : []), ...(images ?? [])],
            structured_result: structured,
          };
        }
        return text;
      } catch (error) {
        progress({ ...event, status: "failed", output: String(error).slice(-4096) });
        throw error;
      }
    },
  };
  return { specs: direct.map(({ spec }) => spec), tools };
});

const codeMode = Effect.fn(function* (grouped: readonly Tool[]) {
  const mode = (yield* Effect.serviceOption(CodeModeConvention)).pipe(Option.getOrUndefined);
  if (mode?.kind !== "shared")
    return yield* failure("Nanocode requires AI.CodeModeAsync or AI.CodeModeEffect");
  const convention = yield* mode.convention;
  const namespaces = new Map<string, DeclaredTool[]>();
  const tools: DeclaredTool[] = [];
  for (const { namespace, declaration } of grouped) {
    if (namespace === undefined) tools.push(declaration);
    else {
      const entries = namespaces.get(namespace) ?? [];
      entries.push(declaration);
      namespaces.set(namespace, entries);
    }
  }
  if (namespaces.has("attachImage") || tools.some((tool) => tool.name === "attachImage"))
    return yield* failure("Code Mode tool name attachImage is reserved");
  tools.push({
    name: "attachImage",
    description:
      "Attach an image from a completed tool call to the model. Count calls in invocation order across all tools. Both indexes start at zero.",
    parameters: {
      type: "object",
      properties: { call: { type: "integer" }, image: { type: "integer" } },
      required: ["call", "image"],
    },
    success: { type: "boolean" },
  });
  const program = convention.program({
    tools,
    namespaces: [...namespaces].map(([name, tools]) => ({ name, tools })),
  });
  const parameters = {
    type: "object",
    properties: { code: { type: "string" } },
    required: ["code"],
  };
  const description = [convention.intro, convention.heading, program.declarations].join("\n");
  const execute: Tool = {
    spec: { name: "execute", description, parameters, effect: "external", content: true },
    declaration: { name: "execute", description, parameters },
    call: (input, id, signal) =>
      Effect.gen(function* () {
        if (
          !input ||
          typeof input !== "object" ||
          !("code" in input) ||
          typeof input.code !== "string"
        )
          return yield* failure("Expected code");
        const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
        const available: Image[][] = [];
        const attached: Image[] = [];
        const calls = Object.fromEntries(
          grouped.map((t) => [
            t.spec.name,
            async (args: unknown) => {
              signal.throwIfAborted();
              const index = available.length;
              available.push([]);
              const result = await run(t.call(args ?? {}, id + "-" + index, signal), { signal });
              available[index] = result.images ?? [];
              return result.structured ?? result.text;
            },
          ]),
        );
        calls.attachImage = async (args: unknown) => {
          signal.throwIfAborted();
          if (
            !args ||
            typeof args !== "object" ||
            !("call" in args) ||
            !("image" in args) ||
            typeof args.call !== "number" ||
            typeof args.image !== "number"
          )
            throw new Error("Expected call and image indexes");
          const image = available[args.call]?.[args.image];
          if (!image) throw new Error("Image not found");
          attached.push(image);
          return true;
        };
        const result = renderEvaluation(yield* mode.evaluator.run(program.wrap(input.code), calls));
        if (result.isError) return yield* failure(result.text);
        return { ...result, images: attached };
      }),
  };
  return execute;
});
