import { isCodeMode, type CodeModeGroup } from "@alchemy.run/ai/CodeMode";
import { Harness as Registry, HarnessError, type EngineSession } from "@alchemy.run/ai/Harness";
import { isMcpServer, type AnyMcpServer } from "@alchemy.run/ai/McpServer";
import { identified } from "@alchemy.run/ai/Middleware";
import type { AnyModel } from "@alchemy.run/ai/Model";
import {
  actingIn,
  captureAs,
  guardTools,
  stateIn,
  storedAs,
  threadStateStoreIn,
  type Requires,
} from "@alchemy.run/ai/Process";
import { type AnyThreadState, type ThreadStateOf } from "@alchemy.run/ai/ThreadState";
import {
  isToolGroup,
  isTool,
  isToolTag,
  type AnyTool,
  type AnyToolTag,
  type ToolGroup,
} from "@alchemy.run/ai/Tool";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { arrayEquals } from "alchemy/Util/equal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Transport } from "nanocode-ts/client";
import { ConfigurationError } from "./ConfigurationError.ts";
import { AuthorizationError, ModelUnavailable, harnessError, storageError } from "./Errors.ts";
import type { ManagedSession, Attachment } from "./Harness.ts";
import { refuseBlankId } from "./internal/requestId.ts";
import { SubagentsTypeId, type ManagesSubagents, type Subagents } from "./Subagents.ts";

export interface MessageOptions {
  readonly requestId?: string;
  readonly attachments?: readonly (Transport.Attachment | Attachment)[];
}

function message(text: string, options?: MessageOptions) {
  const attachments = options?.attachments ?? [];
  const files = attachments.filter((item) => "path" in item);
  const media = attachments.filter((item) => "data" in item);
  return [
    Transport.prompt(text, { attachments: files }),
    { requestId: options?.requestId, attachments: media.length ? media : undefined },
  ] as const;
}

function managed(session: EngineSession): session is ManagedSession {
  return "snapshot" in session;
}

type Tool = AnyTool | AnyToolTag | ToolGroup | AnyMcpServer;
export type Listed = Tool | CodeModeGroup<ReadonlyArray<Tool>>;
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
  Registry | Requires<M[number]> | Requires<T[number]>
> =>
  Effect.gen(function* () {
    const registry = yield* Registry;
    if (registry.engine !== "nanocode")
      return yield* Effect.die(new Error("Provide Nanocode.HarnessLive"));
    const context = yield* Effect.context<Requires<M[number]> | Requires<T[number]>>();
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
    const prefix = "nanocode:standalone/" + encodeURIComponent(options.name ?? "default") + "/";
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
    const identityChanged = harnessError(
      new AuthorizationError({ message: "Nanocode session identity changed" }),
    );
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
          (requested?.tools && !arrayEquals(requested.tools.map(signature), selected.tools))
        )
          return yield* new HarnessError({
            message: "Nanocode session configuration changed. Choose a new session name.",
          });
        // The configuration is written last, so without it an identity is left from a failed open.
        const identity = stored ? yield* storedAs(engine.values, prefix + name) : undefined;
        const given = requested?.as && (yield* captureAs(requested.as));
        if (given && stored && !Equal.equals(given, identity)) return yield* identityChanged;
        if (
          Context.get(context, model).needsAs ||
          selected.tools.some((key) => needsIdentity.has(key))
        ) {
          if (!identified(identity ?? given))
            return yield* harnessError(
              new AuthorizationError({
                message: "Open this Nanocode session with an acting identity (as)",
              }),
            );
        }
        if (!stored) {
          const key = "as:" + prefix + name;
          yield* given ? engine.values.put(key, JSON.stringify(given)) : engine.values.delete(key);
          yield* engine.values.put(configKey(name), JSON.stringify(selected));
        }
        const session = engine.session(prefix + name, {
          model,
          tools: selected.tools.map((key) => byName.get(key)!),
          instructions: selected.instructions,
          findModel: (name) => (name === model.modelName ? model : undefined),
        });
        if (!managed(session)) return yield* Effect.die(new Error("Provide Nanocode.HarnessLive"));
        return session;
      });
    /** Opens the session under its lock, so a delete finds all that is stored of it or nothing. */
    const openFrom = (name: string, requested?: Options) =>
      getUnlocked(name, requested).pipe(
        Effect.flatMap((session) => Effect.map(session.open(), (id) => ({ session, id }))),
        exclusive(name),
      );
    /**
     * The session as it was configured, or nothing. The lookup ties the handle to the session
     * whose configuration and identity were checked, so it is refused on one started since.
     */
    const existingFrom = (name: string, requested?: Options) =>
      Effect.gen(function* () {
        const engine = yield* registry.open;
        if (!(yield* engine.values.get(configKey(name)))) return;
        const session = yield* getUnlocked(name, requested);
        return (yield* session.exists) ? session : undefined;
      }).pipe(exclusive(name));
    yield* registry.add({
      models: options.models,
      tools: [...byName.values()],
      context,
      sessions: { prefix, get: (name) => existingFrom(name) },
    });
    return {
      session: (name: string, defaults?: Options) => {
        const open = openFrom(name, defaults);
        const get = Effect.map(open, ({ session }) => session);
        /** The session for a message. One that can't run doesn't configure it. */
        const taking = ({ requestId }: Pick<MessageOptions, "requestId"> = {}) =>
          Effect.andThen(refuseBlankId(requestId), get);
        const existing = existingFrom(name, defaults);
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
          exists: Effect.map(existing, (session) => session !== undefined),
          snapshot: Effect.flatMap(
            existing,
            (s) => s?.snapshot ?? Effect.succeed({ snapshot: false } as const),
          ),
          compact: Effect.flatMap(opened, (s) => s.compact),
          preconnect: Effect.flatMap(opened, (s) => s.preconnect),
          sideQuestion: (question) => Effect.flatMap(opened, (s) => s.sideQuestion(question)),
          settings: (settings) => Effect.flatMap(opened, (s) => s.settings(settings)),
          open: () => Effect.map(open, ({ id }) => id),
          prompt: (text: string, opts?: MessageOptions) =>
            Effect.flatMap(taking(opts), (s) => s.prompt(...message(text, opts))),
          send: (text: string, opts?: MessageOptions) =>
            Effect.flatMap(taking(opts), (s) => s.send(...message(text, opts))),
          steer: (text: string, opts?: Pick<MessageOptions, "requestId">) =>
            Effect.flatMap(taking(opts), (s) => s.steer(text, { requestId: opts?.requestId })),
          withdraw: (id: string) => Effect.flatMap(existing, (s) => s?.withdraw(id) ?? Effect.void),
          interrupt: Effect.flatMap(existing, (s) => s?.interrupt ?? Effect.void),
          state: (declared) =>
            stateIn(
              declared,
              Effect.gen(function* () {
                return yield* threadStateStoreIn(yield* registry.open, yield* get);
              }),
            ),
          status: Effect.flatMap(
            existing,
            (s) => s?.state ?? Effect.succeed({ status: "idle", queued: [] } as const),
          ),
          history: (...args: Parameters<EngineSession["history"]>) =>
            Effect.flatMap(existing, (s) => s?.history(...args) ?? Effect.succeed({ items: [] })),
          events: (...args: Parameters<EngineSession["events"]>) =>
            get.pipe(
              Effect.map((s) => s.events(...args)),
              Stream.unwrap,
            ),
          delete: Effect.gen(function* () {
            const engine = yield* registry.open;
            const stored = yield* engine.values.get(configKey(name));
            // A session whose models or tools are gone can still be deleted, but not opened.
            const unopened = Effect.sync(() =>
              engine.session(prefix + name, {
                model: options.models[0],
                tools: [],
                instructions: "",
              }),
            );
            if (stored && defaults?.as) {
              const identity = yield* storedAs(engine.values, prefix + name);
              if (!Equal.equals(yield* captureAs(defaults.as), identity))
                return yield* identityChanged;
            }
            // The engine keeps this session if deleting fails, so it needs its stored tools.
            const session = stored
              ? yield* Effect.catch(getUnlocked(name), () => unopened)
              : yield* unopened;
            // Its configuration and identity go with it.
            yield* session.delete;
          }).pipe(exclusive(name)),
        };
      },
    };
  });
