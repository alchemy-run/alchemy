import { isCodeMode, type CodeModeConvention, type CodeModeGroup } from "@alchemy.run/ai/CodeMode";
import { Harness as Registry, HarnessError, type EngineSession } from "@alchemy.run/ai/Harness";
import { isMcpServer, type AnyMcpServer, type McpServerClass } from "@alchemy.run/ai/McpServer";
import type { AnyModel } from "@alchemy.run/ai/Model";
import {
  isToolGroup,
  isTool,
  isToolTag,
  type AnyTool,
  type AnyToolTag,
  type InlineTool,
  type SandboxesFor,
  type ToolClass,
  type ToolGroup,
  type ToolTagClass,
} from "@alchemy.run/ai/Tool";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

type Tool = AnyTool | AnyToolTag | ToolGroup | AnyMcpServer;
export type Listed = Tool | CodeModeGroup<ReadonlyArray<Tool>>;
type Requirements<T> =
  T extends CodeModeGroup<infer Inner>
    ? CodeModeConvention | Requirements<Inner[number]>
    : T extends McpServerClass<infer Self, any>
      ? Self
      : T extends ToolGroup<infer Inner>
        ? Requirements<Inner[number]>
        : T extends ToolTagClass<infer Self, any>
          ? Self
          : T extends ToolClass<any, any, any, infer R>
            ? R
            : T extends InlineTool<any, any, infer Uses>
              ? SandboxesFor<Uses>
              : never;
type ModelsOf<M extends ReadonlyArray<AnyModel>> = M[number] extends infer T
  ? T extends Context.Key<infer I, any>
    ? I
    : never
  : never;

function signature(tool: unknown): string {
  if (isTool(tool) && tool.spec.middleware?.length)
    throw new Error("Use AI.Process for Nanocode tools with middleware");
  if (isTool(tool)) return "tool:" + tool.toolName;
  if (isToolTag(tool)) return "tag:" + tool.toolName;
  if (isMcpServer(tool)) return "mcp:" + tool.serverName;
  if (isCodeMode(tool) || isToolGroup(tool))
    return JSON.stringify([isCodeMode(tool) ? "code" : "group", tool.tools.map(signature)]);
  throw new Error("Unsupported Nanocode tool");
}

type Defaults<M, T> = {
  readonly model?: M;
  readonly tools?: ReadonlyArray<T>;
  readonly instructions?: string;
};

export interface StandaloneSession extends Pick<
  EngineSession,
  "exists" | "steer" | "withdraw" | "interrupt" | "history" | "events" | "delete"
> {
  readonly status: NonNullable<EngineSession["state"]>;
  open(): ReturnType<EngineSession["open"]>;
  send(text: string, options?: { requestId?: string }): ReturnType<EngineSession["send"]>;
  prompt(text: string, options?: { requestId?: string }): ReturnType<EngineSession["prompt"]>;
}

export interface Harness<M, T> {
  session(name: string, defaults?: Defaults<M, T>): StandaloneSession;
}

const registered = new WeakMap<Registry["Service"], Set<string>>();

interface Selection {
  model: string;
  tools: string[];
  instructions: string;
}

/**
 * Open named sessions without declaring an AI.Process. Provide HarnessLive,
 * storage and the listed model and tool layers at initialization. Reuse the
 * same name and selection after eviction. Delete a session to change its tools.
 */
export const Harness = <
  const M extends readonly [AnyModel, ...AnyModel[]],
  const T extends ReadonlyArray<Listed> = readonly [],
>(options: {
  readonly models: M;
  readonly tools?: T;
  readonly name?: string;
}): Effect.Effect<
  Harness<M[number], T[number]>,
  never,
  Registry | ModelsOf<M> | Requirements<T[number]>
> =>
  Effect.gen(function* () {
    const registry = yield* Registry;
    if (registry.engine !== "nanocode")
      return yield* Effect.die(new Error("Provide Nanocode.HarnessLive"));
    const context = yield* Effect.context<ModelsOf<M> | Requirements<T[number]>>();
    for (const model of options.models) {
      if (Context.get(context, model).needsAs)
        return yield* Effect.die(
          new Error("Use AI.Process for models that require an acting identity"),
        );
    }
    const tools: ReadonlyArray<Listed> = options.tools ?? [];
    const byName = new Map(tools.map((tool) => [signature(tool), tool]));
    if (
      byName.size !== tools.length ||
      new Set(options.models.map((m) => m.modelName)).size !== options.models.length
    )
      return yield* Effect.die(new Error("Duplicate Nanocode model or tool"));
    const prefix = "standalone/" + encodeURIComponent(options.name ?? "default") + "/";
    const names = registered.get(registry) ?? new Set<string>();
    if (names.has(prefix))
      return yield* Effect.die(new Error("Give each Nanocode harness a distinct name"));
    names.add(prefix);
    registered.set(registry, names);
    const lock = yield* Semaphore.make(1);
    type Options = Defaults<M[number], T[number]>;
    const configKey = (name: string) => "config:" + prefix + name;
    const sessionFrom = (
      name: string,
      requested?: Options,
    ): Effect.Effect<EngineSession, HarnessError, RuntimeContext> =>
      Effect.gen(function* () {
        const engine = yield* registry.open;
        const stored = yield* engine.values.get(configKey(name));
        if (
          (requested?.model && !options.models.includes(requested.model)) ||
          requested?.tools?.some((tool) => !tools.includes(tool))
        )
          return yield* new HarnessError({
            message: "Model or tool is not listed on this harness",
          });
        const selected: Selection = stored
          ? JSON.parse(stored)
          : {
              model: (requested?.model ?? options.models[0]).modelName,
              tools: (requested?.tools ?? tools).map(signature),
              instructions: requested?.instructions ?? "",
            };
        const model = options.models.find((m) => m.modelName === selected.model);
        if (
          !model ||
          selected.tools.some((key) => !byName.has(key)) ||
          (requested?.model && requested.model !== model) ||
          (requested?.instructions !== undefined &&
            requested.instructions !== selected.instructions) ||
          (requested?.tools &&
            JSON.stringify(requested.tools.map(signature)) !== JSON.stringify(selected.tools))
        )
          return yield* new HarnessError({
            message: "Nanocode session configuration changed. Choose a new session name.",
          });
        if (!stored) yield* engine.values.put(configKey(name), JSON.stringify(selected));
        return engine.session(prefix + name, {
          model,
          tools: selected.tools.map((key) => byName.get(key)!),
          instructions: selected.instructions,
        });
      }).pipe(lock.withPermits(1));
    yield* registry.add({
      models: options.models,
      tools,
      context,
      sessions: { prefix, get: (name) => sessionFrom(name) },
    });
    return {
      session: (name: string, defaults?: Options) => {
        const get = sessionFrom(name, defaults);
        return {
          exists: Effect.gen(function* () {
            const engine = yield* registry.open;
            if (!(yield* engine.values.get(configKey(name)))) return false;
            return yield* (yield* get).exists;
          }),
          open: () => Effect.flatMap(get, (s) => s.open()),
          prompt: (text: string, opts?: { requestId?: string }) =>
            Effect.flatMap(get, (s) => s.prompt(text, { requestId: opts?.requestId })),
          send: (text: string, opts?: { requestId?: string }) =>
            Effect.flatMap(get, (s) => s.send(text, { requestId: opts?.requestId })),
          steer: (...args: Parameters<EngineSession["steer"]>) =>
            Effect.flatMap(get, (s) => s.steer(...args)),
          withdraw: (id: string) => Effect.flatMap(get, (s) => s.withdraw(id)),
          interrupt: Effect.flatMap(get, (s) => s.interrupt),
          status: Effect.flatMap(get, (s) => s.state!),
          history: (...args: Parameters<EngineSession["history"]>) =>
            Effect.flatMap(get, (s) => s.history(...args)),
          events: (...args: Parameters<EngineSession["events"]>) =>
            Stream.unwrap(Effect.map(get, (s) => s.events(...args))),
          delete: Effect.gen(function* () {
            const engine = yield* registry.open;
            yield* engine.session(prefix + name, {
              model: options.models[0],
              tools: [],
              instructions: "",
            }).delete;
            yield* engine.values.delete(configKey(name));
          }).pipe(lock.withPermits(1)),
        };
      },
    };
  });
