import type * as RequestContext from "alchemy/RequestContext";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import type { AnyModel } from "./Model.ts";
import type { SandboxGrantEnv } from "./Sandbox.ts";
import type { HistoryOptions, SessionEvent, SessionPage, SessionState } from "./Session.ts";
import type { ThreadStateStore } from "./ThreadState.ts";

export {
  HistoryOptions,
  LiveTool,
  QueuedMessage,
  SessionEntry,
  SessionEvent,
  SessionCompaction,
  SessionItem,
  SessionLive,
  SessionNotice,
  SessionPage,
  SessionState,
  SessionStatus,
  SessionUsage,
  StopReason,
  ToolCallStatus,
} from "./Session.ts";

/** A harness could not run what a process asked of it. */
export class HarnessError extends Data.TaggedError("HarnessError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** The answer to one message. */
export interface Reply {
  /** The text of the answer. */
  readonly text: string;
}

/** What a message is sent with. */
export interface SendOptions {
  /**
   * Makes the message exactly-once: a retry with the same id, from this
   * instance or a later one, is not run again.
   */
  readonly requestId?: string;
  /** The model that answers from now on. It must be one the process mentions, or the default. */
  readonly model?: AnyModel;
}

/** What a harness runs a session with. */
export interface EngineSessionOptions {
  /** The process's prose, as the model reads it. */
  readonly instructions: string;
  /** Every tool the session may call. */
  readonly tools: ReadonlyArray<unknown>;
  /** The model a new session starts on. */
  readonly model: AnyModel;
  /**
   * The model of this name when the session may still use it. A stored session
   * can name a model its process no longer mentions. Left out, any model the
   * harness has is allowed.
   */
  readonly findModel?: (name: string) => AnyModel | undefined;
}

/** One session, as a harness runs it. */
export interface EngineSession {
  /** Whether the harness has the session. */
  readonly exists: Effect.Effect<boolean, HarnessError, RuntimeContext>;
  /**
   * Make the session if the harness does not have it, without giving it a
   * message. Gives the id its tool calls carry (`AI.ToolCall`'s
   * `conversationId`).
   */
  readonly open: (options?: {
    readonly model?: AnyModel;
    /** Who a new session acts as, for a harness that `keepsValues`. */
    readonly as?: string;
  }) => Effect.Effect<string, HarnessError, RuntimeContext>;
  /** Store a message and return without waiting for the answer. It runs after what is running. */
  readonly send: (
    text: string,
    options?: SendOptions,
  ) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /**
   * Store a message for the turn that is running to read at its next step.
   * With nothing running it starts a turn, as `send` does.
   */
  readonly steer: (
    text: string,
    options?: Pick<SendOptions, "requestId">,
  ) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** Take back a queued message, by its `QueuedMessage` id. Does nothing once it was read. */
  readonly withdraw: (id: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** Send a message and wait for the answer. */
  readonly prompt: (
    text: string,
    options?: SendOptions,
  ) => Effect.Effect<Reply, HarnessError, RuntimeContext>;
  /** Stop the turn that is running. Queued messages stay queued. */
  readonly interrupt: Effect.Effect<void, HarnessError, RuntimeContext>;
  /**
   * The session's status, then every item after `after`, then what happens
   * next. A `live` event follows whenever what is in flight changes: the
   * answer so far, and the tool calls that are running.
   */
  readonly events: (options?: {
    readonly after?: number;
  }) => Stream.Stream<SessionEvent, HarnessError, RuntimeContext>;
  /**
   * Where the session stands now, with what is in flight. Without it, a
   * session's state is the first `status` event of `events`, which has no
   * `live`.
   */
  readonly state?: Effect.Effect<SessionState, HarnessError, RuntimeContext>;
  /** A page of the stored items. */
  readonly history: (
    options?: HistoryOptions,
  ) => Effect.Effect<SessionPage, HarnessError, RuntimeContext>;
  /**
   * Make the session as `open` does, and give where it keeps its
   * `AI.ThreadState`. The store stays with this session: one that takes the
   * name after it is deleted is never reached through it. Without it, the
   * engine's `state` is used.
   */
  readonly threadState?: Effect.Effect<ThreadStateStore["Service"], HarnessError, RuntimeContext>;
  /**
   * Stop the session, then remove everything the harness stored for it: its
   * transcript, what is queued, and its sandbox. The harness no longer has
   * the session afterwards, so its name can be opened again, empty. Does
   * nothing when the harness does not have it.
   */
  readonly delete: Effect.Effect<void, HarnessError, RuntimeContext>;
}

/** Small values kept beside the sessions, in the same storage. */
export interface EngineValues {
  readonly get: (key: string) => Effect.Effect<string | undefined, HarnessError, RuntimeContext>;
  readonly put: (key: string, value: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** Remove a value. Does nothing when there is none. */
  readonly delete: (key: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
}

/** A harness that is open: the sessions it runs. */
export interface Engine {
  readonly session: (name: string, options: EngineSessionOptions) => EngineSession;
  /** Where a session's own values are kept: who it acts as. The model never reads them. */
  readonly values: EngineValues;
  /**
   * The harness stores a new session and who it acts as in one write, and
   * removes both, with the session's state, in one write. Without it, the
   * process writes and removes them beside the session.
   */
  readonly keepsValues?: true;
  /**
   * Where the session with this id keeps its `AI.ThreadState`, when the
   * harness has a place of its own for it: one that is stored with the
   * transcript and copied when the session is forked. Without it, state is
   * kept in `values`.
   */
  readonly state?: (sessionId: string) => ThreadStateStore["Service"];
  /**
   * What the model calls a tool on this harness. `offer` is what the process
   * naming it gives its sessions, for a harness that names a tool by the
   * others it is offered with or by the model.
   */
  readonly toolName: (
    tool: unknown,
    offer?: { readonly tools: ReadonlyArray<unknown>; readonly model: AnyModel },
  ) => string;
}

/** What one process needs its harness to know: its models and tools, and the services behind them. */
export interface Registration {
  /** Rebuild a session with its process's instructions, tools and model after eviction. */
  readonly sessions?: {
    readonly prefix: string;
    /** Gives nothing for a session that was deleted, and never makes one. */
    readonly get: (
      key: string,
    ) => Effect.Effect<EngineSession | undefined, HarnessError, RuntimeContext>;
    /**
     * Whether a session stored with the identity `as` has all of what its tools
     * and the model of this name need now. It can be older than either.
     */
    readonly identified?: (as: RequestContext.Json | undefined, model: string) => boolean;
  };
  readonly models: ReadonlyArray<AnyModel>;
  readonly tools: ReadonlyArray<unknown>;
  readonly context: Context.Context<never>;
  /** What the sandbox of each of the process's sessions is given. */
  readonly sandbox?: SessionGrants;
}

/**
 * What the sandboxes of some sessions are given: those whose name starts
 * with `sessions` (a process's name and `/`). Known from the process alone,
 * so a session that resumes after its host was evicted has it too.
 */
export interface SessionGrants {
  readonly sessions: string;
  readonly grants: ReadonlyArray<SandboxGrantEnv>;
}

/** The grants of the session with this name. */
export const grantsOf = (
  all: ReadonlyArray<SessionGrants>,
  session: string,
): ReadonlyArray<SandboxGrantEnv> =>
  all.flatMap((each) => (session.startsWith(each.sessions) ? each.grants : []));

/**
 * The coding agent that runs processes. A process never names one: provide
 * `Pi.HarnessLive` or `OpenCode.HarnessLive` where the process's other
 * Layers are provided, and every process in that place runs on it.
 *
 * **Example:** Choosing the harness
 * ```typescript
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(
 *       Pi.HarnessLive,
 *       PiCloudflare.DurableObjectStorage,
 *       Pi.CodingTools,
 *       AI.DefaultModel(Smart),
 *       SmartLive,
 *     ),
 *   ),
 * );
 * ```
 */
export class Harness extends Context.Service<
  Harness,
  {
    /** The coding agent's name (`pi`, `opencode`). */
    readonly engine: string;
    /** Tell the harness what a process uses. Called while the process's Layer is built. */
    readonly add: (registration: Registration) => Effect.Effect<void>;
    /** The open harness. It opens once, with everything added before then. */
    readonly open: Effect.Effect<Engine, HarnessError, RuntimeContext>;
  }
>()("AI.Harness") {}

/** What a harness opens with: everything its processes use. */
export interface EngineOptions {
  readonly models: ReadonlyArray<AnyModel>;
  readonly tools: ReadonlyArray<unknown>;
  /** What each process's sessions give their sandbox. */
  readonly grants: ReadonlyArray<SessionGrants>;
}

/** What `makeHarness` opens an engine with. @internal */
export interface ResumableEngineOptions extends EngineOptions {
  /** Whether the session of this name, stored with the identity `as`, may run on a model now. */
  readonly identified: (
    session: string,
    as: RequestContext.Json | undefined,
    model: string,
  ) => boolean;
  /** Resolve a stored session name against the processes registered on this instance. */
  readonly resume: (
    name: string,
  ) => Effect.Effect<EngineSession | undefined, HarnessError, RuntimeContext>;
}

const unique = <T>(items: ReadonlyArray<T>): ReadonlyArray<T> => [...new Set(items)];

/**
 * Build an `AI.Harness` Layer for a coding agent. `make` is the agent's own
 * harness, yielded once with every model and tool the processes of this
 * place use; it finds their implementations in the services the processes
 * were given.
 *
 * @internal
 */
export const makeHarness = <R>(
  engine: string,
  make: (options: ResumableEngineOptions) => Effect.Effect<Engine, never, unknown>,
): Layer.Layer<Harness, never, R> =>
  Layer.effect(
    Harness,
    Effect.gen(function* () {
      const own = yield* Effect.context<never>();
      const registrations: Array<Registration> = [];
      let opened: Engine | undefined;
      let opening: Promise<Engine> | undefined;

      /** Yield the agent's harness, then run the per-instance setup it asked for. */
      const start = Effect.gen(function* () {
        const pending: Array<Effect.Effect<void, never, RuntimeContext>> = [];
        const context = registrations
          .reduce<Context.Context<never>>((all, each) => Context.merge(all, each.context), own)
          .pipe(Context.omit(Scope.Scope));
        const ownerOf = (name: string) =>
          registrations.find((r) => r.sessions && name.startsWith(r.sessions.prefix))?.sessions;
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the processes' contexts hold what their models and tools need
        const built = yield* make({
          identified: (name, as, model) => ownerOf(name)?.identified?.(as, model) ?? true,
          resume: (name) => {
            const owner = ownerOf(name);
            return owner
              ? owner.get(name.slice(owner.prefix.length))
              : Effect.fail(new HarnessError({ message: "No registered process owns " + name }));
          },
          models: unique(registrations.flatMap((each) => each.models)),
          tools: unique(registrations.flatMap((each) => each.tools)),
          grants: registrations.flatMap((each) =>
            each.sandbox === undefined ? [] : [each.sandbox],
          ),
        }).pipe(
          Effect.provideContext(
            Context.add(context, InstanceSetup, { add: (effect) => void pending.push(effect) }),
          ),
        ) as Effect.Effect<Engine>;
        for (const effect of pending) yield* effect;
        opened = built;
        return built;
      });

      const open = Effect.gen(function* () {
        if (opened !== undefined) return opened;
        if (opening === undefined) {
          const context = yield* Effect.context<RuntimeContext>();
          opening = Effect.runPromiseWith(context)(start);
        }
        return yield* Effect.tryPromise({
          try: () => opening!,
          catch: (cause) =>
            new HarnessError({ message: `The ${engine} harness did not open`, cause }),
        });
      });

      // Where an instance has a setup step (a Durable Object), the harness
      // opens there: after every process registered, before any event.
      const setup = yield* Effect.serviceOption(InstanceSetup);
      if (Option.isSome(setup)) setup.value.add(Effect.ignore(open));

      return {
        engine,
        add: (registration) =>
          Effect.suspend(() => {
            if (opened !== undefined || opening !== undefined) {
              return Effect.die(
                new HarnessError({
                  message:
                    "A process was added after its harness opened. Yield every process where the runtime's dependencies are resolved (a Durable Object's outer Effect).",
                }),
              );
            }
            // A session's name must lead back to the one registration that owns it.
            const prefix = registration.sessions?.prefix;
            const other = registrations.find(
              ({ sessions }) =>
                prefix !== undefined &&
                sessions !== undefined &&
                (prefix.startsWith(sessions.prefix) || sessions.prefix.startsWith(prefix)),
            );
            if (other !== undefined) {
              return Effect.die(
                new HarnessError({
                  message: `Sessions named "${prefix}…" and "${other.sessions!.prefix}…" would overlap on one harness. Give each process a name that is not the start of another's.`,
                }),
              );
            }
            // A harness finds a model by its name, for a stored session and for the service behind it.
            const models = unique([...registrations, registration].flatMap((each) => each.models));
            const names = new Set<string>();
            for (const { modelName } of models) {
              if (names.has(modelName)) {
                return Effect.die(
                  new HarnessError({
                    message: `Two models named "${modelName}" would run on one harness. Give each its own name, or share one declaration.`,
                  }),
                );
              }
              names.add(modelName);
            }
            registrations.push(registration);
            return Effect.void;
          }),
        open,
      };
    }),
  ) as Layer.Layer<Harness, never, R>;

/**
 * Values kept for the life of the instance: what a harness falls back to
 * on storage that has nowhere to keep them.
 *
 * @internal
 */
export const memoryValues = (): EngineValues => {
  const values = new Map<string, string>();
  return {
    get: (key) => Effect.sync(() => values.get(key)),
    put: (key, value) => Effect.sync(() => void values.set(key, value)),
    delete: (key) => Effect.sync(() => void values.delete(key)),
  };
};
