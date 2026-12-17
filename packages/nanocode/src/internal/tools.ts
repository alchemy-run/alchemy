import { CodeModeConvention, renderEvaluation, isCodeMode } from "@alchemy.run/ai/CodeMode";
import type { DeclaredTool } from "@alchemy.run/ai/Declarations";
import type { SessionGrants } from "@alchemy.run/ai/Harness";
import { grantsOf } from "@alchemy.run/ai/Harness";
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
  isToolTag,
  ToolCall,
  type ToolSpec,
  type ToolHandler,
  type ToolTagService,
  parametersJsonSchema,
  callTool,
} from "@alchemy.run/ai/Tool";
import { isToolGroup } from "@alchemy.run/ai/Tool";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { McpClient } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

interface Tool {
  namespace?: string;
  declaration: DeclaredTool;
  spec: Contracts.HostTool;
  call: (
    input: unknown,
    id: string,
    signal: AbortSignal,
  ) => Effect.Effect<{ text: string; structured?: unknown }, unknown, RuntimeContext>;
}

export const resolve = Effect.fn(function* (
  ref: unknown,
  session: string,
  key: string,
  sandboxes: Sandboxes["Service"] | undefined,
  grants: readonly SessionGrants[],
): Effect.fn.Return<readonly Tool[], unknown, RuntimeContext> {
  if (isMcpServer(ref)) {
    const { client } = yield* ref;
    const listed = yield* Effect.gen(function* () {
      return yield* (yield* McpClient.McpClient).listTools();
    }).pipe(Effect.provide(client));
    return listed.map((t) => ({
      namespace: ref.serverName,
      declaration: {
        name: t.name,
        callAs: ref.serverName + "_" + t.name,
        success: t.outputSchema,
        parameters: t.inputSchema,
        description: t.description ?? t.name,
      },
      spec: {
        name: ref.serverName + "_" + t.name,
        parameters: t.inputSchema,
        description: t.description ?? t.name,
      },
      call: (input) =>
        Effect.gen(function* () {
          const result = yield* (yield* McpClient.McpClient).callTool({
            tool: t,
            arguments: input as Record<string, unknown>,
          });
          const text = result.content
            .map((block) => (block.type === "text" ? block.text : JSON.stringify(block)))
            .join("\n");
          const structured = result.structuredContent;
          const output = !text && structured !== undefined ? JSON.stringify(structured) : text;
          if (result.isError) return yield* failure(output);
          return { text: output, structured };
        }).pipe(Effect.provide(client)),
    }));
  }
  const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
  const open = yield* Effect.cached(
    Effect.tryPromise({
      try: async () => {
        if (!sandboxes) throw new Error("Provide AI.Sandboxes to use this tool");
        return sandboxOf(await run(sandboxes.open(key)));
      },
      catch: (cause) =>
        new SandboxError({ operation: "open", code: "unknown", message: String(cause) }),
    }),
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
) {
  const list = refs.flatMap(flatten);
  const resolveAll = (entries: unknown[]) =>
    Effect.map(
      Effect.forEach([...new Set(entries)], (ref) => resolve(ref, session, key, sandboxes, grants)),
      (groups) => groups.flat(),
    );
  const direct = yield* resolveAll(list.filter((ref) => !isCodeMode(ref)));
  const grouped = yield* resolveAll(
    list.filter(isCodeMode).flatMap((group) => group.tools.flatMap(flatten)),
  );
  if (!grouped.length) return direct;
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
    spec: { name: "execute", description, parameters, effect: "external" },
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
        let count = 0;
        const calls = Object.fromEntries(
          grouped.map((t) => [
            t.spec.name,
            async (args: unknown) => {
              signal.throwIfAborted();
              const result = await run(t.call(args ?? {}, id + "-" + count++, signal), { signal });
              return result.structured ?? result.text;
            },
          ]),
        );
        const result = renderEvaluation(yield* mode.evaluator.run(program.wrap(input.code), calls));
        if (result.isError) return yield* failure(result.text);
        return result;
      }),
  };
  return [...direct, execute];
});
