import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import { CodingTools } from "@alchemy.run/ai/CodingTools";
import { grantsOf, type SessionGrants } from "@alchemy.run/ai/Harness";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import { Sandbox, SandboxError, sandboxOf, granting, Sandboxes } from "@alchemy.run/ai/Sandbox";
import { CodingTools as SandboxCodingTools } from "@alchemy.run/ai/SandboxCodingTools";
import type { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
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
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";
import { workspaceHost } from "./workspace.ts";

type Content =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string; detail: "auto" };

interface ToolOutput {
  text: string;
  content?: Content[];
  structured?: unknown;
}

interface Tool {
  spec: Contracts.HostTool;
  call: (
    input: unknown,
    id: string,
  ) => Effect.Effect<ToolOutput, unknown, RuntimeContext | ThreadStateStore>;
}

const resolve = Effect.fn(function* (
  ref: unknown,
  session: string,
  sandbox: Sandbox["Service"],
): Effect.fn.Return<readonly Tool[], unknown, RuntimeContext | Scope.Scope> {
  if (isMcpServer(ref)) {
    const { client } = yield* ref;
    const mcp = Context.get(yield* Layer.build(client), McpClient.McpClient);
    const listed = yield* mcp.listTools();
    return listed.map((t): Tool => {
      const spec = {
        name: ref.serverName + "_" + t.name,
        parameters: t.inputSchema,
        description: t.description ?? t.name,
      };
      return {
        spec: { ...spec, effect: "external", content: true },
        call: (input, callId) =>
          Effect.gen(function* () {
            const result = yield* mcp.callTool({
              tool: t,
              arguments: input as Record<string, unknown>,
            });
            const content = result.content.map((block): Content =>
              block.type === "image"
                ? {
                    type: "input_image",
                    image_url: "data:" + block.mimeType + ";base64," + bytesToBase64(block.data),
                    detail: "auto",
                  }
                : {
                    type: "input_text",
                    text: block.type === "text" ? block.text : JSON.stringify(block),
                  },
            );
            const structured = result.structuredContent;
            const text =
              content
                .flatMap((part) => (part.type === "input_text" ? [part.text] : []))
                .join("\n") ||
              JSON.stringify(structured) ||
              "";
            if (result.isError) return yield* failure(text);
            if (!content.length && text) content.push({ type: "input_text", text });
            return { text, content, structured };
          }).pipe(Effect.provideService(ToolCall, { conversationId: session, callId })),
      };
    });
  }
  let spec: ToolSpec;
  let handler: ToolHandler<ToolSpec>;
  if (isToolTag(ref)) {
    const impl = yield* Effect.service(ref as unknown as Context.Key<never, ToolTagService>);
    if (impl.kind === "native") {
      return yield* failure("Cannot use " + impl.engine + " tool " + ref.toolName + " on Nanocode");
    }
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

export const toolset = Effect.fn(function* (
  refs: readonly unknown[],
  session: string,
  key: string,
  sandboxes: Sandboxes["Service"] | undefined,
  grants: readonly SessionGrants[],
  root: string | undefined,
  cwd: string | undefined,
) {
  const context = yield* Effect.context<RuntimeContext | ThreadStateStore>();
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
  let codeMode = false;
  const flatten = (ref: unknown): unknown[] => {
    if (isCodeMode(ref)) codeMode = true;
    return isToolGroup(ref) || isCodeMode(ref) ? ref.tools.flatMap(flatten) : [ref];
  };
  const listed = new Set(refs.flatMap(flatten));
  const coding = CodingTools.tools.filter((tag) => listed.has(tag));
  const native = coding.filter((tag: Context.Key<unknown, ToolTagService>) => {
    const impl = Context.getUnsafe(context, tag);
    return impl.kind === "native" && impl.engine === "nanocode";
  });
  // A workspace exposes the backend's whole tool set, even with an explicit root.
  const full = native.length === CodingTools.tools.length;
  const useWorkspace = full || (coding.length === 0 && !!root);
  for (const tag of native) listed.delete(tag);
  const resolveTool = (ref: unknown) => resolve(ref, session, sandbox);
  const direct = (yield* Effect.forEach(listed, resolveTool)).flat();
  if (native.length && !full) {
    if (!sandboxes) return yield* failure("Provide AI.Sandboxes to use coding tools");
    const subset = yield* Effect.forEach(native, resolveTool).pipe(
      Effect.provide(SandboxCodingTools),
      Effect.provideService(Sandboxes, sandboxes),
    );
    direct.push(...subset.flat());
  }
  const handlers = new Map(direct.map((tool) => [tool.spec.name, tool]));
  if (handlers.size !== direct.length) return yield* failure("Duplicate Nanocode tool name");
  const run = Effect.runPromiseWith(context);
  const tools: NonNullable<Contracts.RuntimeOptions["tools"]> = {
    async call(name, input, signal, { call_id: callId }) {
      signal.throwIfAborted();
      const handler = handlers.get(name);
      if (!handler) throw new Error("Unknown tool " + name);
      const { text, content, structured } = await run(handler.call(input, callId), { signal });
      if (content) return { content, structured_result: structured };
      return structured === undefined ? text : structured;
    },
  };
  return {
    specs: direct.map(({ spec }) => spec),
    tools,
    codeMode,
    workspace: useWorkspace ? yield* workspaceHost(sandbox, root ?? cwd) : undefined,
  };
});
