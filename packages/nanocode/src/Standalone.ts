import { isCodeMode, type CodeModeConvention, type CodeModeGroup } from "@alchemy.run/ai/CodeMode";
import { Harness as Registry, HarnessError, type EngineSession } from "@alchemy.run/ai/Harness";
import { isMcpServer, type AnyMcpServer, type McpServerClass } from "@alchemy.run/ai/McpServer";
import type { AnyModel } from "@alchemy.run/ai/Model";
import { actingIn, guardTools, stateIn, storedAs } from "@alchemy.run/ai/Process";
import {
  threadStateStoreOf,
  type AnyThreadState,
  type ThreadStateOf,
} from "@alchemy.run/ai/ThreadState";
import {
  isToolGroup,
  isTool,
  isToolTag,
  type AnyTool,
  type AnyToolTag,
  type InlineTool,
  type ChecksOf,
  type SandboxesFor,
  type ToolClass,
  type ToolGroup,
  type ToolTagClass,
} from "@alchemy.run/ai/Tool";
import * as RequestContext from "alchemy/RequestContext";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Transport } from "nanocode-ts/client";
import { ConfigurationError } from "./ConfigurationError.ts";
import { AuthorizationError, ModelUnavailable, harnessError, storageError } from "./Errors.ts";
import type { ManagedSession, ImageAttachment } from "./Harness.ts";
import { SubagentsTypeId, type ManagesSubagents, type Subagents } from "./Subagents.ts";

export interface MessageOptions {
  readonly requestId?: string;
  readonly attachments?: readonly (Transport.Attachment | ImageAttachment)[];
}

function message(text: string, options?: MessageOptions) {
  const attachments = options?.attachments ?? [];
  const files = attachments.filter((item) => "path" in item);
  const images = attachments.filter((item) => "data" in item);
  return [
    Transport.prompt(text, { attachments: files }),
    { requestId: options?.requestId, images: images.length ? images : undefined },
  ] as const;
}

function managed(session: EngineSession): session is ManagedSession {
  return "snapshot" in session;
}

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
            : T extends InlineTool<any, infer Spec, infer Uses>
              ? SandboxesFor<Uses> | ChecksOf<Spec>
              : never;
type ModelsOf<M extends ReadonlyArray<AnyModel>> = M[number] extends infer T
  ? T extends Context.Key<infer I, any>
    ? I
    : never
  : never;

function signature(tool: unknown): string {
  if (isTool(tool)) return "tool:" + tool.toolName;
  if (isToolTag(tool)) return "tag:" + tool.toolName;
  if (isMcpServer(tool)) return "mcp:" + tool.serverName;
  if (isCodeMode(tool) || isToolGroup(tool))
    return JSON.stringify([isCodeMode(tool) ? "code" : "group", tool.tools.map(signature)]);
  throw new ConfigurationError({ message: "Unsupported Nanocode tool" });
}

type Defaults<M, T> = {
  readonly as?: Context.Context<never>;
  readonly model?: M;
  readonly tools?: ReadonlyArray<T>;
  readonly instructions?: string;
};

/** Pass the session to `Nanocode.subagents` to control its child agents. */
export interface StandaloneSession
  extends
    ManagesSubagents,
    Pick<
      ManagedSession,
      | "exists"
      | "steer"
      | "withdraw"
      | "interrupt"
      | "history"
      | "events"
      | "delete"
      | "snapshot"
      | "compact"
      | "sideQuestion"
      | "preconnect"
      | "settings"
    > {
  state<S extends AnyThreadState>(declared: S): ThreadStateOf<S["spec"]["initial"], HarnessError>;
  readonly status: NonNullable<EngineSession["state"]>;
  open(): ReturnType<EngineSession["open"]>;
  send(text: string, options?: MessageOptions): ReturnType<EngineSession["send"]>;
  prompt(text: string, options?: MessageOptions): ReturnType<EngineSession["prompt"]>;
}

export interface Harness<M, T> {
  session(name: string, defaults?: Defaults<M, T>): StandaloneSession;
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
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
    const tools: ReadonlyArray<Listed> = options.tools ?? [];
    const needsIdentity = new Set<string>();
    const byName = new Map<string, unknown>();
    const cache = new WeakMap<object, unknown>();
    for (const tool of tools) {
      const key = signature(tool);
      const guard = guardTools(actingIn(registry), context, cache, () => needsIdentity.add(key));
      byName.set(key, yield* guard(tool));
    }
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
    const locks = new Map<string, { lock: Semaphore.Semaphore; users: number }>();
    const exclusive =
      (name: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const entry = locks.get(name) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
            entry.users++;
            locks.set(name, entry);
            return entry;
          }),
          ({ lock }) => lock.withPermits(1)(effect),
          (entry) =>
            Effect.sync(() => {
              if (--entry.users === 0) locks.delete(name);
            }),
        );
    type Options = Defaults<M[number], T[number]>;
    const configKey = (name: string) => "config:" + prefix + name;
    const getUnlocked = (
      name: string,
      requested?: Options,
    ): Effect.Effect<ManagedSession, HarnessError, RuntimeContext> =>
      Effect.gen(function* () {
        const engine = yield* registry.open;
        const stored = yield* engine.values.get(configKey(name));
        if (requested?.model && !options.models.includes(requested.model))
          return yield* harnessError(new ModelUnavailable({ model: requested.model.modelName }));
        if (requested?.tools?.some((tool) => !tools.includes(tool)))
          return yield* new HarnessError({
            message: "Tool is not listed on this harness",
          });
        const selected: Selection = stored
          ? ((yield* decodeJson(stored).pipe(Effect.mapError(storageError))) as Selection)
          : {
              model: (requested?.model ?? options.models[0]).modelName,
              tools: (requested?.tools ?? tools).map(signature),
              instructions: requested?.instructions ?? "",
            };
        const model = options.models.find((m) => m.modelName === selected.model);
        if (!model) return yield* harnessError(new ModelUnavailable({ model: selected.model }));
        if (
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
        const identity = yield* storedAs(engine.values, prefix + name);
        const given =
          requested?.as &&
          (yield* RequestContext.capture.pipe(Effect.provideContext(requested.as)));
        if (given && identity && !Equal.equals(given, identity))
          return yield* harnessError(
            new AuthorizationError({ message: "Nanocode session identity changed" }),
          );
        if (
          Context.get(context, model).needsAs ||
          selected.tools.some((key) => needsIdentity.has(key))
        ) {
          if (!Object.keys(identity ?? given ?? {}).length)
            return yield* harnessError(
              new AuthorizationError({
                message: "Open this Nanocode session with an acting identity (as)",
              }),
            );
        }
        if (!stored) {
          if (given) yield* engine.values.put("as:" + prefix + name, JSON.stringify(given));
          yield* engine.values.put(configKey(name), JSON.stringify(selected));
        } else if (given && !identity) {
          return yield* harnessError(
            new AuthorizationError({ message: "Nanocode session identity changed" }),
          );
        }
        const session = engine.session(prefix + name, {
          model,
          tools: selected.tools.map((key) => byName.get(key)!),
          instructions: selected.instructions,
        });
        if (!managed(session)) return yield* Effect.die(new Error("Provide Nanocode.HarnessLive"));
        return session;
      });
    const sessionFrom = (name: string, requested?: Options) =>
      getUnlocked(name, requested).pipe(exclusive(name));
    yield* registry.add({
      models: options.models,
      tools: [...byName.values()],
      context,
      sessions: { prefix, get: (name) => sessionFrom(name) },
    });
    return {
      session: (name: string, defaults?: Options) => {
        const get = sessionFrom(name, defaults);
        const existing = Effect.gen(function* () {
          const engine = yield* registry.open;
          if (!(yield* engine.values.get(configKey(name)))) return;
          return yield* getUnlocked(name, defaults);
        }).pipe(exclusive(name));
        const opened = Effect.flatMap(existing, (session) =>
          session
            ? Effect.succeed(session)
            : Effect.fail(new HarnessError({ message: "Open the session first" })),
        );
        const children: Subagents = {
          agents: Effect.flatMap(opened, (s) => s.subagents.agents),
          agentsPage: (o) => Effect.flatMap(opened, (s) => s.subagents.agentsPage(o)),
          events: (id, o) => Effect.flatMap(opened, (s) => s.subagents.events(id, o)),
          sendUserMessage: (id, text, priority) =>
            Effect.flatMap(opened, (s) => s.subagents.sendUserMessage(id, text, priority)),
          sideQuestion: (id, question) =>
            Effect.flatMap(opened, (s) => s.subagents.sideQuestion(id, question)),
          setBudget: (id, usd) => Effect.flatMap(opened, (s) => s.subagents.setBudget(id, usd)),
          interrupt: (id) => Effect.flatMap(opened, (s) => s.subagents.interrupt(id)),
          close: (id) => Effect.flatMap(opened, (s) => s.subagents.close(id)),
        };
        return {
          [SubagentsTypeId]: children,
          exists: Effect.flatMap(existing, (s) => s?.exists ?? Effect.succeed(false)),
          snapshot: Effect.flatMap(
            existing,
            (s) => s?.snapshot ?? Effect.succeed({ snapshot: false } as const),
          ),
          compact: Effect.flatMap(opened, (s) => s.compact),
          preconnect: Effect.flatMap(opened, (s) => s.preconnect),
          sideQuestion: (question) => Effect.flatMap(opened, (s) => s.sideQuestion(question)),
          settings: (settings) => Effect.flatMap(opened, (s) => s.settings(settings)),
          open: () => Effect.flatMap(get, (s) => s.open()),
          prompt: (text: string, opts?: MessageOptions) =>
            Effect.flatMap(get, (s) => s.prompt(...message(text, opts))),
          send: (text: string, opts?: MessageOptions) =>
            Effect.flatMap(get, (s) => s.send(...message(text, opts))),
          steer: (...args: Parameters<EngineSession["steer"]>) =>
            Effect.flatMap(get, (s) => s.steer(...args)),
          withdraw: (id: string) => Effect.flatMap(get, (s) => s.withdraw(id)),
          interrupt: Effect.flatMap(get, (s) => s.interrupt),
          state: (declared) =>
            stateIn(
              declared,
              Effect.gen(function* () {
                const id = yield* (yield* get).open();
                return threadStateStoreOf((yield* registry.open).values, id);
              }),
            ),
          status: Effect.flatMap(get, (s) => s.state!),
          history: (...args: Parameters<EngineSession["history"]>) =>
            Effect.flatMap(get, (s) => s.history(...args)),
          events: (...args: Parameters<EngineSession["events"]>) =>
            Stream.unwrap(Effect.map(get, (s) => s.events(...args))),
          delete: Effect.gen(function* () {
            const engine = yield* registry.open;
            if (defaults?.as && (yield* engine.values.get(configKey(name))))
              yield* getUnlocked(name, defaults);
            yield* engine.session(prefix + name, {
              model: options.models[0],
              tools: [],
              instructions: "",
            }).delete;
            yield* engine.values.delete("as:" + prefix + name);
            yield* engine.values.delete(configKey(name));
          }).pipe(exclusive(name)),
        };
      },
    };
  });
