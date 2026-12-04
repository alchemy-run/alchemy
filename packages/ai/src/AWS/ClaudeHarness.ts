/**
 * `AI.Harness` on Claude Managed Agents for Amazon Bedrock.
 *
 * @module
 */
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { CurrentCaller } from "alchemy/CapabilityGraph";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { McpClient } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  CodeModeConvention,
  isCodeMode,
  renderEvaluation,
  type Convention,
  type Evaluator,
} from "../CodeMode.ts";
import * as CodingToolTags from "../CodingTools.ts";
import type { DeclaredNamespace, DeclaredTool, JsonSchema } from "../Declarations.ts";
import {
  grantsOf,
  HarnessError,
  makeHarness,
  memoryValues,
  type Engine,
  type EngineOptions,
  type EngineSession,
  type EngineValues,
  type Harness,
  type SessionEvent,
} from "../Harness.ts";
import { isMcpServer, type AnyMcpServer, type McpServerService } from "../McpServer.ts";
import type { AnyModel, ModelService } from "../Model.ts";
import {
  granting,
  Sandbox,
  SandboxError,
  Sandboxes,
  sandboxOf,
  type SandboxHandle,
} from "../Sandbox.ts";
import type { SessionEntry, SessionItem, SessionStatus } from "../Session.ts";
import {
  callTool,
  isToolGroup,
  isToolTag,
  parametersJsonSchema,
  ToolCall,
  type AnyToolTag,
  type ToolHandler,
  type ToolSpec,
  type ToolTagClass,
  type ToolTagService,
} from "../Tool.ts";
import { ClaudeStorage } from "./ClaudeStorage.ts";
import { containerOf } from "./internal.ts";

/** The name this harness's own tools are provided under. */
const ENGINE = "claude";

/** The harness's own tool that runs a program. */
const CODEMODE_TOOL = "codemode";

/**
 * A session's title at the service, which is how it is found again by name
 * without storage. A title holds 500 characters: a longer name keeps its
 * end, where the session's own key is.
 */
const titleOf = (name: string) => `alchemy:${name.slice(-480)}`;

type Event = Bedrock.ManagedAgentEvent;

const native = <Self>(tag: ToolTagClass<Self, string>): Layer.Layer<Self> =>
  tag.native(ENGINE, tag.toolName);

/**
 * A Layer for every tool in `AI.CodingTools`: Claude's own `bash`, `read`,
 * `edit`, `write`, `grep` and `glob`. They run in the session's container on
 * the runtime {@link ClaudeHarness} was given, never in your program.
 *
 * @layer
 * @provides AI.Bash, AI.Read, AI.Edit, AI.Write, AI.Grep, AI.Glob
 */
export const ClaudeCodingTools = Layer.mergeAll(
  native(CodingToolTags.Bash),
  native(CodingToolTags.Read),
  native(CodingToolTags.Edit),
  native(CodingToolTags.Write),
  native(CodingToolTags.Grep),
  native(CodingToolTags.Glob),
);

/** What a tool call gave the model. */
interface Result {
  readonly text: string;
  readonly structured?: unknown;
  readonly isError: boolean;
}

/** What a tool's handler runs with. */
type Services = Context.Context<Sandbox | ToolCall>;

/** A tool the service asks this host to run: yours, or one of an MCP server's. */
interface Own {
  /** What the model, or a program, calls it. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  /** An MCP server's name: a program finds its tools under it. */
  readonly namespace?: string;
  readonly declared: DeclaredTool;
  readonly run: (args: unknown, services: Services) => Effect.Effect<Result, never, RuntimeContext>;
}

/** What a tool a process mentions is, on this harness. */
type Resolved =
  | { readonly kind: "native"; readonly name: string }
  | { readonly kind: "own"; readonly tools: ReadonlyArray<Own> };

const keyOf = (tool: unknown): string =>
  isMcpServer(tool)
    ? `mcp:${tool.serverName}`
    : isToolTag(tool)
      ? tool.key
      : (tool as { toolName: string }).toolName;

const flatten = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.flatMap((tool) => (isToolGroup(tool) ? flatten(tool.tools) : [tool]));

/** A name the service accepts for a tool, and a program for an identifier. */
const nameOf = (...parts: ReadonlyArray<string>) =>
  parts.map((part) => part.replace(/[^a-zA-Z0-9_]/g, "_")).join("_");

const failed = (error: Bedrock.ManagedAgentsError) =>
  new HarnessError({ message: `Claude Managed Agents: ${error.message}`, cause: error });

const messageOf = (cause: unknown): string =>
  cause !== null && typeof cause === "object" && "message" in cause
    ? String((cause as { message: unknown }).message)
    : String(cause);

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((block: { type?: unknown; text?: unknown }) =>
          block?.type === "text" && typeof block.text === "string"
            ? block.text
            : JSON.stringify(block),
        )
        .join("")
    : typeof content === "string"
      ? content
      : "";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The transcript item an event is, when it is one. */
const itemOf = (event: Event, names: Map<string, string>): SessionItem | undefined => {
  switch (event.type) {
    case "user.message":
      return { type: "user", text: textOf(event.content) };
    case "agent.message":
      return { type: "assistant", text: textOf(event.content), toolCalls: [] };
    case "agent.tool_use":
    case "agent.custom_tool_use":
    case "agent.mcp_tool_use":
      names.set(event.id, str(event.name));
      return {
        type: "assistant",
        text: "",
        toolCalls: [{ id: event.id, name: str(event.name), input: event.input }],
      };
    case "user.tool_result":
    case "agent.tool_result":
    case "agent.mcp_tool_result":
    case "user.custom_tool_result": {
      const callId = str(event.tool_use_id ?? event.custom_tool_use_id ?? event.mcp_tool_use_id);
      return {
        type: "tool",
        callId,
        name: names.get(callId) ?? "",
        output: textOf(event.content),
        isError: event.is_error === true,
      };
    }
    default:
      return undefined;
  }
};

/** Whether the session is working, as its events say. */
const statusOf = (events: ReadonlyArray<Event>): SessionStatus => {
  for (let i = events.length - 1; i >= 0; i--) {
    const type = events[i]!.type;
    if (type === "session.status_running") return "working";
    if (type === "session.status_idle" || type === "session.status_terminated") return "idle";
  }
  return "idle";
};

const stopReason = (event: Event) =>
  (event.stop_reason as { type?: string; event_ids?: ReadonlyArray<string> } | undefined) ?? {};

/** What a turn is waiting on, if anything: the custom tool calls nobody answered. */
const pendingCalls = (events: ReadonlyArray<Event>): ReadonlyArray<Event> => {
  const answered = new Set(
    events
      .filter((event) => event.type === "user.custom_tool_result")
      .map((event) => str(event.custom_tool_use_id)),
  );
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === "session.status_running") return [];
    if (event.type !== "session.status_idle") continue;
    const reason = stopReason(event);
    if (reason.type !== "requires_action") return [];
    const asked = new Set(reason.event_ids ?? []);
    return events.filter(
      (call) =>
        call.type === "agent.custom_tool_use" && asked.has(call.id) && !answered.has(call.id),
    );
  }
  return [];
};

/** Whether the turn that began with the event `anchor` is over. */
const turnEnded = (events: ReadonlyArray<Event>, anchor: string | undefined): boolean => {
  const from = anchor === undefined ? 0 : events.findIndex((event) => event.id === anchor) + 1;
  for (let i = events.length - 1; i >= from; i--) {
    const event = events[i]!;
    if (event.type === "session.status_running") return false;
    if (event.type === "session.status_terminated" || event.type === "session.deleted") return true;
    if (event.type === "session.status_idle") return stopReason(event).type !== "requires_action";
  }
  return false;
};

const digest = (value: unknown) =>
  Effect.promise(async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...hash.subarray(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  });

/** The declarations of `tools`: the harness's own first, then each server's. */
const namespaceOf = (tools: ReadonlyArray<Own>): Omit<DeclaredNamespace, "name"> => {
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

const engine = (sessions: Bedrock.AgentSessionClient, options: EngineOptions) =>
  Effect.gen(function* () {
    const captured = yield* Effect.context<never>();
    // Where each session's turn is followed, and where MCP clients live:
    // they outlive the call that sent a message.
    const scope = yield* Scope.make();
    const storage = Option.getOrUndefined(yield* Effect.serviceOption(ClaudeStorage));
    // The sessions' containers, as the Layer beside this one gives them.
    const containers = Option.getOrUndefined(yield* Effect.serviceOption(Sandboxes));

    // Resolve every model and tool here, where their Layers are provided.
    const models = new Map<string, string>();
    for (const model of options.models as ReadonlyArray<AnyModel>) {
      const service = yield* Effect.service(model as Context.Key<unknown, ModelService>);
      if (service.options.id === undefined) {
        return yield* Effect.die(
          new HarnessError({
            message: `The model ${model.modelName} is not one Bedrock hosts. Claude Managed Agents calls the model itself: provide it with AIAWS.Model.`,
          }),
        );
      }
      models.set(model.modelName, service.options.id);
    }

    const direct = flatten(options.tools.filter((tool) => !isCodeMode(tool)));
    const programs = flatten(options.tools.filter(isCodeMode).flatMap((group) => group.tools));
    const codemode = programs.length === 0 ? undefined : yield* CodeModeConvention;
    if (codemode !== undefined && codemode.kind !== "shared") {
      return yield* Effect.die(
        new HarnessError({
          message: `AIAWS.ClaudeHarness runs programs itself: provide AI.CodeModeAsync or AI.CodeModeEffect, not ${codemode.engine}'s code mode.`,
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

    const ownTool = (name: string, spec: ToolSpec, handler: ToolHandler<ToolSpec>): Own => ({
      name: nameOf(name),
      description: spec.description,
      inputSchema: parametersJsonSchema(spec),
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
          Effect.catchCause((cause) =>
            Effect.succeed({ text: messageOf(Cause.squash(cause)), isError: true }),
          ),
        ),
    });

    /** An MCP server's tools, reached from this host: its client never enters the container. */
    const serverTools = Effect.fn(function* (server: AnyMcpServer) {
      const { client: layer } = yield* Effect.service(
        server as Context.Key<unknown, McpServerService>,
      );
      const client = yield* Layer.buildWithScope(layer, scope).pipe(
        Effect.map((built) => Context.get(built, McpClient.McpClient)),
        Effect.mapError(
          (cause) =>
            new HarnessError({
              message: `MCP server ${server.serverName}: ${messageOf(cause)}`,
              cause,
            }),
        ),
        Effect.orDie,
      );
      const listed = yield* client.listTools().pipe(
        Effect.mapError(
          (cause) =>
            new HarnessError({
              message: `MCP server ${server.serverName}: ${messageOf(cause)}`,
              cause,
            }),
        ),
        Effect.orDie,
      );
      return listed.map((tool): Own => ({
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
            Effect.catchCause((cause) =>
              Effect.succeed({
                text: `MCP server ${server.serverName}: ${messageOf(Cause.squash(cause))}`,
                isError: true,
              }),
            ),
          ),
      }));
    });

    const resolved = new Map<string, Resolved>();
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
        } else if (impl.engine === ENGINE) {
          resolved.set(key, { kind: "native", name: String(impl.tool) });
        } else {
          return yield* Effect.die(
            new HarnessError({
              message: `AI.Tool/${tag.toolName} was given ${impl.engine}'s tool, which only runs on that harness. Provide AIAWS.ClaudeCodingTools, or your own.`,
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
            message: `Claude's own ${keyOf(tool)} runs in the session's container, where a program cannot call it. List it outside AI.CodeMode(...).`,
          }),
        );
      }
    }

    /** The context tools run with: what the harness was given, and the caller's runtime. */
    const base = Effect.map(Effect.context<RuntimeContext>(), (call) =>
      Context.merge(captured, call).pipe(Context.omit(Scope.Scope)),
    );

    const noSandbox = (operation: string) =>
      Effect.fail(
        new SandboxError({
          operation,
          code: "unsupported",
          message: "This harness was given no AI.Sandboxes: provide AIAWS.ClaudeHarness whole.",
        }),
      );
    /**
     * The session's container as `AI.Sandbox`: the one Claude's coding tools
     * work in, opened on a tool's first use.
     */
    const sandboxFor = (id: string, name: string): Sandbox["Service"] => {
      if (containers === undefined) {
        return {
          exec: () => noSandbox("exec"),
          readFile: () => noSandbox("readFile"),
          readTextFile: () => noSandbox("readTextFile"),
          writeFile: () => noSandbox("writeFile"),
        };
      }
      const opened = Effect.map(
        // A harness runs this where the platform's runtime context is provided.
        containers.open(id) as unknown as Effect.Effect<SandboxHandle>,
        (handle) => granting(sandboxOf(handle), grantsOf(options.grants, name)),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SandboxError({ operation: "open", code: "unknown", message: messageOf(cause) }),
        ),
      );
      // The container is the harness's to give, as every harness's sandbox
      // is: a tool that asks for `AI.Sandbox` is not held to having bound it.
      const own = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.provideService(effect, CurrentCaller, undefined);
      return {
        exec: (line, options) =>
          own(Effect.flatMap(opened, (sandbox) => sandbox.exec(line, options))),
        readFile: (path) => own(Effect.flatMap(opened, (sandbox) => sandbox.readFile(path))),
        readTextFile: (path) =>
          own(Effect.flatMap(opened, (sandbox) => sandbox.readTextFile(path))),
        writeFile: (path, content) =>
          own(Effect.flatMap(opened, (sandbox) => sandbox.writeFile(path, content))),
      };
    };

    const ids = new Map<string, string>();
    const driving = new Map<string, Fiber.Fiber<void, HarnessError>>();
    const requests = new Set<string>();

    const values: EngineValues =
      storage === undefined
        ? memoryValues()
        : {
            get: (key) => storage.get(`value/${key}`),
            put: (key, value) => storage.put(`value/${key}`, value),
            delete: (key) => storage.delete(`value/${key}`),
          };

    const session = (name: string, session: Parameters<Engine["session"]>[1]): EngineSession => {
      const given = (tools: ReadonlyArray<unknown>) =>
        flatten(tools).flatMap((tool) => {
          const found = resolved.get(keyOf(tool));
          return found === undefined ? [] : [found];
        });
      const mentioned = given(session.tools.filter((tool) => !isCodeMode(tool)));
      const natives = mentioned.flatMap((tool) => (tool.kind === "native" ? [tool.name] : []));
      const called = mentioned.flatMap((tool) => (tool.kind === "own" ? tool.tools : []));
      const programmed = given(
        session.tools.filter(isCodeMode).flatMap((group) => group.tools),
      ).flatMap((tool) => (tool.kind === "own" ? tool.tools : []));
      const declared =
        program === undefined || programmed.length === 0
          ? undefined
          : program.convention.program(namespaceOf(programmed));
      const own = new Map(called.map((tool) => [tool.name, tool] as const));

      /** Run one program where the evaluator runs it, with every tool it may call. */
      const runProgram = (code: string, services: Services) =>
        Effect.gen(function* () {
          const context = yield* Effect.context<RuntimeContext>();
          const tools = Object.fromEntries(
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
          return renderEvaluation(yield* program!.evaluator.run(declared!.wrap(code), tools));
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.succeed({ text: messageOf(Cause.squash(cause)), isError: true }),
          ),
        );

      const sessionKey = `session/${name}`;
      const lookup = Effect.suspend(() => {
        const known = ids.get(name);
        if (known !== undefined) return Effect.succeed<string | undefined>(known);
        // With storage, what it says is the truth; without, the service is asked.
        const found =
          storage === undefined
            ? Effect.mapError(sessions.find({ title: titleOf(name) }), failed)
            : storage.get(sessionKey);
        return Effect.tap(found, (id) =>
          Effect.sync(() => void (id !== undefined && ids.set(name, id))),
        );
      });

      /** The session, made on `model` if there is none. */
      const ensure = Effect.fn(function* (model: AnyModel) {
        const existing = yield* lookup;
        if (existing !== undefined) return existing;
        const modelId = models.get(model.modelName);
        if (modelId === undefined) {
          return yield* Effect.fail(
            new HarnessError({ message: `The model ${model.modelName} is not on this harness.` }),
          );
        }
        const config = {
          model: modelId,
          system:
            declared === undefined
              ? session.instructions
              : [
                  session.instructions,
                  "# Code mode",
                  `The tools declared below are called only from programs, which the \`${CODEMODE_TOOL}\` tool runs.`,
                  program!.convention.heading,
                  `\`\`\`ts\n${declared.declarations}\n\`\`\``,
                ].join("\n\n"),
          tools: [
            ...(natives.length === 0
              ? []
              : [
                  {
                    type: "agent_toolset_20260401",
                    default_config: {
                      enabled: false,
                      permission_policy: { type: "always_allow" },
                    },
                    configs: natives.map((tool) => ({ name: tool, enabled: true })),
                  },
                ]),
            ...called.map((tool) => ({
              type: "custom",
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema,
            })),
            ...(declared === undefined
              ? []
              : [
                  {
                    type: "custom",
                    name: CODEMODE_TOOL,
                    description: program!.convention.intro,
                    input_schema: {
                      type: "object",
                      properties: {
                        code: { type: "string", description: "The program's source." },
                      },
                      required: ["code"],
                    },
                  },
                ]),
          ],
        };
        // An agent never changes: a process whose prose or tools change gets another.
        const agent = yield* sessions
          .agent({ name: `alchemy-${yield* digest(config)}`, ...config })
          .pipe(Effect.mapError(failed));
        const created = yield* sessions
          .create({ agent, title: titleOf(name) })
          .pipe(Effect.mapError(failed));
        if (storage !== undefined && !(yield* storage.create(sessionKey, created))) {
          // Another host started this session first: its session is the one.
          yield* Effect.ignore(sessions.delete(created));
          const winner = (yield* storage.get(sessionKey)) ?? created;
          ids.set(name, winner);
          return winner;
        }
        ids.set(name, created);
        return created;
      });

      const listed = (id: string) =>
        Effect.map(Stream.runCollect(sessions.list(id)), (events) => Array.from(events));

      /** Run what one custom tool call asks for, and give the service its result. */
      const answer = Effect.fn(function* (id: string, call: Event) {
        const services = Context.make(ToolCall, { conversationId: id, callId: call.id }).pipe(
          Context.add(Sandbox, sandboxFor(id, name)),
        );
        const tool = own.get(str(call.name));
        const input = (call.input ?? {}) as { readonly code?: unknown };
        const result: Result =
          str(call.name) === CODEMODE_TOOL && declared !== undefined
            ? yield* runProgram(typeof input.code === "string" ? input.code : "", services)
            : tool === undefined
              ? { text: `No tool ${str(call.name)}`, isError: true }
              : yield* tool.run(input, services);
        yield* sessions.send(id, [
          {
            type: "user.custom_tool_result",
            custom_tool_use_id: call.id,
            content: [{ type: "text", text: result.text }],
            is_error: result.isError,
          },
        ]);
      });

      /**
       * The session's events, once every tool call the turn is waiting on
       * has been answered here. A message sent without waiting leaves its
       * turn to whoever is listening; on a host that stops between requests
       * (a Lambda Function) nobody is, so whatever reads the session next
       * answers what it finds waiting.
       */
      const settled = (
        id: string,
      ): Effect.Effect<ReadonlyArray<Event>, HarnessError, RuntimeContext> =>
        Effect.gen(function* () {
          const events = yield* listed(id);
          const calls = driving.has(name) ? [] : pendingCalls(events);
          if (calls.length === 0) return events;
          yield* Effect.forEach(calls, (call) => answer(id, call), { concurrency: 4 });
          return yield* listed(id);
        }).pipe(Effect.mapError(failed));

      /**
       * Follow the turn that began with `anchor` until it ends, answering
       * the custom tool calls it stops for. It keeps nothing: started again
       * after anything, it finds where the turn stands from the events.
       */
      const drive = (id: string, anchor: string | undefined): Effect.Effect<void, HarnessError> =>
        Effect.gen(function* () {
          const context = yield* base;
          while (true) {
            // Listen before reading, so a turn that stops while the events
            // are read is still noticed.
            const stopped = yield* Deferred.make<void>();
            const listening = yield* sessions.follow(id).pipe(
              Stream.takeUntil((event) => event.type.startsWith("session.status_")),
              Stream.runDrain,
              Effect.ignore,
              Effect.ensuring(Deferred.succeed(stopped, undefined)),
              Effect.provideContext(context),
              Effect.forkChild,
            );
            const events = yield* listed(id).pipe(Effect.provideContext(context));
            const calls = pendingCalls(events);
            if (calls.length === 0 && turnEnded(events, anchor)) {
              yield* Fiber.interrupt(listening);
              return;
            }
            if (calls.length > 0) {
              yield* Fiber.interrupt(listening);
              yield* Effect.forEach(calls, (call) => answer(id, call), { concurrency: 4 }).pipe(
                Effect.provideContext(context),
              );
              continue;
            }
            // The service closes a quiet connection after ten minutes: read again then.
            yield* Deferred.await(stopped).pipe(Effect.timeoutOption("30 seconds"));
            yield* Fiber.interrupt(listening);
          }
        }).pipe(Effect.mapError(failed)) as Effect.Effect<void, HarnessError>;

      const userTexts = (events: ReadonlyArray<Event>) =>
        events
          .filter((event) => event.type === "user.message")
          .map((event) => textOf(event.content));

      /**
       * Whether the message of this request still has to be sent. With
       * storage, the request is recorded before it is sent, with how many
       * messages the session had: a host that finds it recorded asks the
       * service whether the message arrived since.
       */
      const claim = Effect.fn(function* (id: string, requestId: string, text: string) {
        const key = `${name}/${requestId}`;
        if (storage === undefined) {
          if (requests.has(key)) return false;
          requests.add(key);
          return true;
        }
        const before = userTexts(yield* listed(id).pipe(Effect.mapError(failed))).length;
        if (yield* storage.create(`request/${key}`, String(before))) return true;
        const recorded = Number((yield* storage.get(`request/${key}`)) ?? before);
        const since = userTexts(yield* listed(id).pipe(Effect.mapError(failed))).slice(recorded);
        return !since.includes(text);
      });

      /** Store a message, and follow its turn where the engine lives. */
      const submit = Effect.fn(function* (
        text: string,
        sent: { readonly requestId?: string; readonly model?: AnyModel } | undefined,
      ) {
        const existing = yield* lookup;
        if (existing !== undefined && sent?.model !== undefined) {
          return yield* Effect.fail(
            new HarnessError({
              message:
                "Claude Managed Agents fixes a session's model when it starts: name the model on the first message.",
            }),
          );
        }
        const id = existing ?? (yield* ensure(sent?.model ?? session.model));
        const context = yield* base;
        const follow = (anchor: string | undefined) =>
          Effect.gen(function* () {
            // One follower per session: a newer message's follower takes over.
            const running = driving.get(name);
            if (running !== undefined) yield* Fiber.interrupt(running);
            const fiber = yield* drive(id, anchor).pipe(
              Effect.ensuring(Effect.sync(() => void driving.delete(name))),
              Effect.provideContext(context),
              Effect.forkIn(scope),
            );
            driving.set(name, fiber);
            return fiber;
          });
        if (sent?.requestId !== undefined && !(yield* claim(id, sent.requestId, text))) {
          // Sent before, perhaps by a host that is gone: its turn is followed from here.
          return driving.get(name) ?? (yield* follow(undefined));
        }
        const stored = yield* sessions
          .send(id, [{ type: "user.message", content: [{ type: "text", text }] }])
          .pipe(Effect.mapError(failed));
        return yield* follow(stored.at(-1)?.id);
      });

      const entries = (events: ReadonlyArray<Event>): ReadonlyArray<SessionEntry> => {
        const names = new Map<string, string>();
        let seq = 0;
        return events.flatMap((event) => {
          const item = itemOf(event, names);
          return item === undefined ? [] : [{ seq: ++seq, item }];
        });
      };

      return {
        exists: Effect.map(lookup, (id) => id !== undefined),
        open: (opened) => ensure(opened?.model ?? session.model),
        send: (text, sent) => Effect.asVoid(submit(text, sent)),
        // The service gives a message sent mid-turn to the turn at its next step.
        steer: (text, sent) => Effect.asVoid(submit(text, sent)),
        // Once stored, a message is the service's: it cannot be taken back.
        withdraw: () => Effect.void,
        prompt: (text, sent) =>
          Effect.gen(function* () {
            yield* Fiber.join(yield* submit(text, sent));
            const id = (yield* lookup)!;
            const events = yield* listed(id).pipe(Effect.mapError(failed));
            const said = events.findLast((event) => event.type === "agent.message");
            return { text: said === undefined ? "" : textOf(said.content) };
          }),
        interrupt: Effect.gen(function* () {
          const id = yield* lookup;
          if (id === undefined) return;
          yield* sessions.send(id, [{ type: "user.interrupt" }]).pipe(Effect.mapError(failed));
        }),
        events: (options) =>
          Stream.unwrap(
            Effect.map(lookup, (id) => {
              if (id === undefined) {
                return Stream.make<[SessionEvent]>({ type: "status", status: "idle", queued: [] });
              }
              // What this stream has said so far, across reconnects.
              let emitted = options?.after ?? 0;
              let status: SessionStatus | undefined;
              const round = Effect.map(settled(id), (events): ReadonlyArray<SessionEvent> => {
                const now = statusOf(events);
                const fresh = entries(events).filter((entry) => entry.seq > emitted);
                const out: Array<SessionEvent> = [];
                if (status !== now) out.push({ type: "status", status: now, queued: [] });
                status = now;
                for (const entry of fresh) out.push({ type: "item", ...entry });
                emitted = Math.max(emitted, fresh.at(-1)?.seq ?? emitted);
                return out;
              });
              // Read, then wait for the service to say something happened, then read again.
              const waited = sessions
                .follow(id)
                .pipe(
                  Stream.take(1),
                  Stream.runDrain,
                  Effect.ignore,
                  Effect.timeoutOption("30 seconds"),
                );
              return Stream.fromEffect(round).pipe(
                Stream.concat(
                  Stream.fromEffect(Effect.andThen(waited, round)).pipe(
                    Stream.repeat(Schedule.forever),
                  ),
                ),
                Stream.flatMap((events) => Stream.fromIterable(events)),
              );
            }),
          ),
        history: (options) =>
          Effect.gen(function* () {
            const id = yield* lookup;
            if (id === undefined) return { items: [] };
            const all = entries(yield* settled(id));
            const take = options?.take ?? 50;
            const desc = options?.order === "desc";
            const after = options?.after;
            const ordered = desc ? all.toReversed() : all;
            const from = ordered.filter((entry) =>
              after === undefined ? true : desc ? entry.seq < after : entry.seq > after,
            );
            const items = from.slice(0, take);
            return {
              items,
              ...(from.length > take ? { next: items.at(-1)!.seq } : {}),
            };
          }),
        delete: Effect.gen(function* () {
          const running = driving.get(name);
          if (running !== undefined) yield* Fiber.interrupt(running);
          driving.delete(name);
          const id = yield* lookup;
          if (id === undefined) return;
          // A running session cannot be deleted: stop its turn first.
          const idle = sessions.status(id).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (status) => status !== "running",
              times: 30,
            }),
          );
          if ((yield* sessions.status(id).pipe(Effect.mapError(failed))) === "running") {
            yield* sessions.send(id, [{ type: "user.interrupt" }]).pipe(Effect.mapError(failed));
            yield* idle.pipe(Effect.mapError(failed));
          }
          yield* sessions.delete(id).pipe(Effect.mapError(failed));
          if (storage !== undefined) yield* storage.delete(sessionKey);
          ids.delete(name);
        }),
      };
    };

    return {
      session,
      values,
      toolName: (tool) => {
        const found = resolved.get(keyOf(tool));
        if (found === undefined) return keyOf(tool);
        return found.kind === "native" ? found.name : (found.tools[0]?.name ?? keyOf(tool));
      },
    } satisfies Engine;
  });

/**
 * Run processes on Claude Managed Agents for Amazon Bedrock: Claude's own
 * agent loop, operated by AWS and signed for with the host's role. There is
 * no API key, and the transcript, the queue and the turn are kept by the
 * service, so a host that restarts finds a turn where it stands.
 *
 * `runtime` is where Claude's coding tools run: an
 * `AWS.BedrockAgentCore.Runtime` on AWS's tool runner image, one container
 * per session. Everything else a process mentions runs in your program,
 * with its bindings, when the model calls it: your own tools (`AI.Tool`),
 * the tools of an MCP server (`AI.McpServer`), and the programs of
 * `AI.CodeMode(...)`. A tool's `AI.Sandbox` is that session's container, so
 * it sees the files Claude's tools wrote. Every model must be one Bedrock
 * hosts (`AIAWS.Model`), named by its inference profile.
 *
 * The host must run as an IAM role: the service refuses a user's key. A
 * session's model is fixed by its first message, and a session keeps the
 * prose and tools it started with. The service counts every message and
 * every tool result against 60 sends a minute for the account: reach tools
 * that are called often from programs, which answer many calls in one.
 * Provide `AIAWS.ClaudeTableStorage` wherever a host can restart.
 *
 * What a sandbox is granted (`SandboxGrant`) reaches the commands your
 * tools run through `AI.Sandbox`, never the ones Claude's own `bash` runs.
 *
 * **Example:** A process on Claude Managed Agents
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart } from "./Models.ts";
 * import { Sessions } from "./Sessions.ts";
 * import { ToolRunner } from "./ToolRunner.ts";
 *
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(
 *       AIAWS.ClaudeCodingTools,
 *       AIAWS.ClaudeTableStorage(Sessions),
 *       AI.DefaultModel(Smart),
 *     ).pipe(
 *       Layer.provideMerge(
 *         Layer.mergeAll(
 *           AIAWS.ClaudeHarness(ToolRunner),
 *           AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
 *         ),
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const ClaudeHarness = <E, R>(
  runtime: Effect.Effect<AgentCore.Runtime, E, R>,
): Layer.Layer<Harness | Sandboxes, E, R> =>
  Layer.mergeAll(
    Layer.unwrap(
      Effect.gen(function* () {
        const sessions = yield* Bedrock.CreateAgentSession(yield* runtime);
        return makeHarness<never>(ENGINE, (options) => engine(sessions, options));
      }),
    ).pipe(Layer.provide(Bedrock.CreateAgentSessionHttp)),
    // A session's sandbox is its container on the runtime: the key is the
    // session's id at the service, and its life is the session's. A tool
    // that uses `AI.Sandbox` reaches the runtime through this Layer.
    Layer.effect(
      Sandboxes,
      Effect.gen(function* () {
        const command = yield* AgentCore.InvokeAgentRuntimeCommand(yield* runtime);
        return {
          open: (key) => Effect.succeed(containerOf(command, key)),
          suspend: () => Effect.void,
          remove: () => Effect.void,
        };
      }),
    ).pipe(Layer.provide(AgentCore.InvokeAgentRuntimeCommandHttp)),
  ) as Layer.Layer<Harness | Sandboxes, E, R>;
