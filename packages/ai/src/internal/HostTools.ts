/**
 * The tools a harness runs in the host when the model's loop runs somewhere
 * else (a service, a sandbox): tools of your own, an MCP server's tools and
 * code mode programs. Their bindings and credentials stay in the host.
 *
 * @module
 */
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { McpClient } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import {
  CodeModeConvention,
  isCodeMode,
  renderEvaluation,
  type Convention,
  type Evaluator,
} from "../CodeMode.ts";
import type { DeclaredNamespace, DeclaredTool, JsonSchema } from "../Declarations.ts";
import { HarnessError } from "../Harness.ts";
import { isMcpServer, type AnyMcpServer, type McpServerService } from "../McpServer.ts";
import type { Sandbox } from "../Sandbox.ts";
import type { ThreadStateStore } from "../ThreadState.ts";
import {
  callTool,
  isToolGroup,
  isToolTag,
  parametersJsonSchema,
  type AnyToolTag,
  type ToolCall,
  type ToolHandler,
  type ToolSpec,
  type ToolTagService,
} from "../Tool.ts";

/** The harness's own tool that runs a program. */
export const CODEMODE_TOOL = "codemode";

/** What a tool call gave the model. */
export interface HostResult {
  readonly text: string;
  readonly structured?: unknown;
  readonly isError: boolean;
}

/** What a tool's handler runs with. */
export type HostServices = Context.Context<Sandbox | ToolCall | ThreadStateStore>;

/** A tool the model's loop asks this host to run: yours, or one of an MCP server's. */
export interface HostTool {
  /** What the model, or a program, calls it. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  /** An MCP server's name: a program finds its tools under it. */
  readonly namespace?: string;
  readonly declared: DeclaredTool;
  readonly run: (
    args: unknown,
    services: HostServices,
  ) => Effect.Effect<HostResult, never, RuntimeContext>;
}

/** What a tool a process mentions is, on a harness. */
export type ResolvedTool =
  | { readonly kind: "native"; readonly name: string }
  | { readonly kind: "own"; readonly tools: ReadonlyArray<HostTool> };

export const keyOf = (tool: unknown): string =>
  isMcpServer(tool)
    ? `mcp:${tool.serverName}`
    : isToolTag(tool)
      ? tool.key
      : (tool as { toolName: string }).toolName;

export const flatten = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.flatMap((tool) => (isToolGroup(tool) ? flatten(tool.tools) : [tool]));

/** A name a model's API accepts for a tool, and a program for an identifier. */
export const nameOf = (...parts: ReadonlyArray<string>) =>
  parts.map((part) => part.replace(/[^a-zA-Z0-9_]/g, "_")).join("_");

export const messageOf = (cause: unknown): string =>
  cause !== null && typeof cause === "object" && "message" in cause
    ? String((cause as { message: unknown }).message)
    : String(cause);

/** What the model reads when a tool died: what went wrong. */
const thrown =
  (prefix = "") =>
  (cause: Cause.Cause<unknown>): Effect.Effect<HostResult> => {
    const squashed = Cause.squash(cause);
    return Effect.succeed({ text: `${prefix}${messageOf(squashed)}`, isError: true });
  };

/** The declarations of `tools`: the harness's own first, then each server's. */
const namespaceOf = (tools: ReadonlyArray<HostTool>): Omit<DeclaredNamespace, "name"> => {
  const namespaces = new Map<string, DeclaredTool[]>();
  for (const { declared, namespace } of tools) {
    if (namespace === undefined) continue;
    namespaces.set(namespace, [...(namespaces.get(namespace) ?? []), declared]);
  }
  return {
    tools: tools.flatMap(({ declared, namespace }) => (namespace === undefined ? [declared] : [])),
    namespaces: [...namespaces].map(([name, tools]) => ({ name, tools })),
  };
};

/** How a harness names itself where a tool it cannot run is refused. */
export interface HostToolsOptions {
  /** The name the harness's own tools are provided under. */
  readonly engine: string;
  /** The harness, as a reader would write it: `AIAWS.ManagedAgentsHarness`. */
  readonly harness: string;
  /** The Layer that provides the harness's own coding tools. */
  readonly codingTools: string;
  /** Where the harness's own tools run, as a refusal says it. */
  readonly where: string;
  /** Every tool the harness's processes mention. */
  readonly tools: ReadonlyArray<unknown>;
  /** Where MCP clients live: they outlive the call that sent a message. */
  readonly scope: Scope.Scope;
}

/** A tool as a model's API is told about it. */
export interface HostToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
}

/** The tools of one session. */
export interface SessionTools {
  /** The harness's own tools the session may use, by the harness's names. */
  readonly natives: ReadonlyArray<string>;
  /** Every tool the host runs for the session, the program runner among them. */
  readonly definitions: ReadonlyArray<HostToolDefinition>;
  /** What the session's instructions say about programs, when it has any. */
  readonly programs: string | undefined;
  /** Run the tool the model called by `name`. */
  readonly call: (
    name: string,
    input: unknown,
    services: HostServices,
  ) => Effect.Effect<HostResult, never, RuntimeContext>;
}

/**
 * Resolve every tool where its Layer is provided. Dies with a
 * {@link HarnessError} for a tool the harness cannot run.
 */
export const resolveHostTools = (options: HostToolsOptions) =>
  Effect.gen(function* () {
    const direct = flatten(options.tools.filter((tool) => !isCodeMode(tool)));
    const programs = flatten(options.tools.filter(isCodeMode).flatMap((group) => group.tools));
    const codemode = programs.length === 0 ? undefined : yield* CodeModeConvention;
    if (codemode !== undefined && codemode.kind !== "shared") {
      return yield* Effect.die(
        new HarnessError({
          message: `${options.harness} runs programs itself: provide AI.CodeModeAsync or AI.CodeModeEffect, not ${codemode.engine}'s code mode.`,
        }),
      );
    }
    const program: { readonly convention: Convention; readonly evaluator: Evaluator } | undefined =
      codemode === undefined
        ? undefined
        : {
            evaluator: codemode.evaluator,
            convention: yield* codemode.convention.pipe(
              Effect.mapError(
                (cause) => new HarnessError({ message: `Code mode: ${cause.message}`, cause }),
              ),
              Effect.orDie,
            ),
          };

    const ownTool = (name: string, spec: ToolSpec, handler: ToolHandler<ToolSpec>): HostTool => ({
      name: nameOf(name),
      description: spec.description,
      inputSchema: parametersJsonSchema(spec, { numbers: "plain" }),
      declared: {
        name,
        callAs: nameOf(name),
        description: spec.description,
        parameters: spec.parameters,
        success: spec.success,
        ...(spec.failure === undefined ? {} : { failure: spec.failure }),
      },
      run: (args, services) =>
        callTool(spec, handler, args).pipe(
          Effect.provideContext(services),
          Effect.scoped,
          // A defect or bad arguments: the model reads what went wrong.
          Effect.catchCause(thrown()),
        ),
    });

    /** An MCP server's tools, reached from this host: its client stays here. */
    const serverTools = Effect.fn(function* (server: AnyMcpServer) {
      const { client: layer } = yield* Effect.service(
        server as Context.Key<unknown, McpServerService>,
      );
      const refused = (cause: unknown) =>
        new HarnessError({
          message: `MCP server ${server.serverName}: ${messageOf(cause)}`,
          cause,
        });
      const client = yield* Layer.buildWithScope(layer, options.scope).pipe(
        Effect.map((built) => Context.get(built, McpClient.McpClient)),
        Effect.mapError(refused),
        Effect.orDie,
      );
      const listed = yield* client.listTools().pipe(Effect.mapError(refused), Effect.orDie);
      return listed.map((tool): HostTool => ({
        name: nameOf(server.serverName, tool.name),
        description: tool.description ?? tool.title ?? tool.name,
        inputSchema: tool.inputSchema as object,
        namespace: server.serverName,
        declared: {
          name: tool.name,
          callAs: nameOf(server.serverName, tool.name),
          description: tool.description ?? tool.title ?? tool.name,
          parameters: tool.inputSchema as JsonSchema,
          ...(tool.outputSchema === undefined ? {} : { success: tool.outputSchema as JsonSchema }),
        },
        run: (args) =>
          client.callTool({ tool, arguments: args as Record<string, unknown> }).pipe(
            Effect.map((result) => ({
              text: result.content
                .map((block) => (block.type === "text" ? block.text : JSON.stringify(block)))
                .join("\n"),
              ...(result.isError !== true && result.structuredContent !== undefined
                ? { structured: result.structuredContent }
                : {}),
              isError: result.isError === true,
            })),
            Effect.catchCause(thrown(`MCP server ${server.serverName}: `)),
          ),
      }));
    });

    const resolved = new Map<string, ResolvedTool>();
    for (const tool of [...direct, ...programs]) {
      const key = keyOf(tool);
      if (resolved.has(key)) continue;
      if (isMcpServer(tool)) {
        resolved.set(key, { kind: "own", tools: yield* serverTools(tool) });
        continue;
      }
      if (isToolTag(tool)) {
        const tag: AnyToolTag = tool;
        const impl = yield* Effect.service(tool as unknown as Context.Key<unknown, ToolTagService>);
        if (impl.kind === "tool") {
          resolved.set(key, {
            kind: "own",
            tools: [ownTool(tag.toolName, impl.spec, impl.handler)],
          });
        } else if (impl.engine === options.engine) {
          resolved.set(key, { kind: "native", name: String(impl.tool) });
        } else {
          return yield* Effect.die(
            new HarnessError({
              message: `AI.Tool/${tag.toolName} was given ${impl.engine}'s tool, which only runs on that harness. Provide ${options.codingTools}, or your own.`,
            }),
          );
        }
        continue;
      }
      const own = tool as { toolName: string; spec: ToolSpec; handler?: ToolHandler<ToolSpec> };
      const handler =
        own.handler ??
        (yield* (
          (tool as { impl?: Effect.Effect<ToolHandler<ToolSpec>> }).impl ??
          Effect.service(tool as unknown as Context.Key<unknown, ToolHandler<ToolSpec>>)
        ));
      resolved.set(key, { kind: "own", tools: [ownTool(own.toolName, own.spec, handler)] });
    }
    for (const tool of programs) {
      if (resolved.get(keyOf(tool))?.kind === "native") {
        return yield* Effect.die(
          new HarnessError({
            message: `${options.harness}'s own ${keyOf(tool)} runs ${options.where}, where a program cannot call it. List it outside AI.CodeMode(...).`,
          }),
        );
      }
    }

    const forSession = (tools: ReadonlyArray<unknown>): SessionTools => {
      const given = (some: ReadonlyArray<unknown>) =>
        flatten(some).flatMap((tool) => {
          const found = resolved.get(keyOf(tool));
          return found === undefined ? [] : [found];
        });
      const mentioned = given(tools.filter((tool) => !isCodeMode(tool)));
      const called = mentioned.flatMap((tool) => (tool.kind === "own" ? tool.tools : []));
      const programmed = given(tools.filter(isCodeMode).flatMap((group) => group.tools)).flatMap(
        (tool) => (tool.kind === "own" ? tool.tools : []),
      );
      const declared =
        program === undefined || programmed.length === 0
          ? undefined
          : program.convention.program(namespaceOf(programmed));
      const own = new Map(called.map((tool) => [tool.name, tool] as const));

      /** Run one program where the evaluator runs it, with every tool it may call. */
      const runProgram = (code: string, services: HostServices) =>
        Effect.gen(function* () {
          const context = yield* Effect.context<RuntimeContext>();
          const callable = Object.fromEntries(
            programmed.map((tool) => [
              tool.name,
              async (args: unknown) => {
                const result = await Effect.runPromiseWith(context)(tool.run(args ?? {}, services));
                // A rejection is how the script's call fails.
                if (result.isError) throw new Error(result.text);
                return result.structured ?? result.text;
              },
            ]),
          );
          return renderEvaluation(yield* program!.evaluator.run(declared!.wrap(code), callable));
        }).pipe(Effect.catchCause(thrown()));

      return {
        natives: mentioned.flatMap((tool) => (tool.kind === "native" ? [tool.name] : [])),
        definitions: [
          ...called.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
          ...(declared === undefined
            ? []
            : [
                {
                  name: CODEMODE_TOOL,
                  description: program!.convention.intro,
                  inputSchema: {
                    type: "object",
                    properties: {
                      code: { type: "string", description: "The program's source." },
                    },
                    required: ["code"],
                  },
                },
              ]),
        ],
        programs:
          declared === undefined
            ? undefined
            : [
                "# Code mode",
                `The tools declared below are called only from programs, which the \`${CODEMODE_TOOL}\` tool runs.`,
                program!.convention.heading,
                `\`\`\`ts\n${declared.declarations}\n\`\`\``,
              ].join("\n\n"),
        call: (name, input, services) => {
          if (name === CODEMODE_TOOL && declared !== undefined) {
            const code = (input as { readonly code?: unknown } | null)?.code;
            return runProgram(typeof code === "string" ? code : "", services);
          }
          const tool = own.get(name);
          return tool === undefined
            ? Effect.succeed({ text: `No tool ${name}`, isError: true })
            : tool.run(input ?? {}, services);
        },
      };
    };

    return {
      forSession,
      /** Whether a tool a process mentions is one of the harness's own. */
      isNative: (tool: unknown): boolean => resolved.get(keyOf(tool))?.kind === "native",
      /** What a transcript calls a tool a process mentions. */
      toolName: (tool: unknown): string => {
        const found = resolved.get(keyOf(tool));
        if (found === undefined) return keyOf(tool);
        return found.kind === "native" ? found.name : (found.tools[0]?.name ?? keyOf(tool));
      },
    };
  });
