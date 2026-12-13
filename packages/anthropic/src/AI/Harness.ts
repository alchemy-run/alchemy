import { isCodeMode } from "@alchemy.run/ai/CodeMode";
import {
  HarnessError,
  makeHarness,
  type Engine,
  type EngineOptions,
  type EngineSession,
  type EngineValues,
  type Harness as AiHarness,
  type SendOptions,
  type SessionEvent,
  type SessionState,
} from "@alchemy.run/ai/Harness";
import { isMcpServer } from "@alchemy.run/ai/McpServer";
import type { AnyModel, ModelService } from "@alchemy.run/ai/Model";
import {
  callTool,
  isTool,
  isToolTag,
  parametersJsonSchema,
  ToolCall,
  toolKind,
  type ToolHandler,
  type ToolResult,
  type ToolSpec,
  type ToolTagService,
} from "@alchemy.run/ai/Tool";
import { Callbacks, type Callback } from "alchemy/Callback";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import { ObjectState } from "alchemy/Workers/ObjectHost";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Agent } from "../Agent.ts";
import { CreateSession, type SessionOverrides, type SessionsClient } from "../CreateSession.ts";
import { CreateSessionHttp } from "../CreateSessionHttp.ts";
import { Environment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";
import { ENGINE, type NativeTool } from "./CodingTools.ts";
import { read, type LogEvent, type PendingCall, type View } from "./Transcript.ts";

/** Options of {@link Harness}. */
export interface HarnessOptions {
  /**
   * The environment every session's container is made from: its network
   * access and its packages.
   * @default an `Anthropic.Environment` with unrestricted networking
   */
  readonly environment?: Environment;
  /**
   * The agent every session references. A session runs its process's prose,
   * tools and model in place of this agent's, so only what a process cannot
   * say is read from it: its skills and its execution identity.
   * @default an `Anthropic.Agent` with no prompt and no tools
   */
  readonly agent?: Agent;
}

/** The agent sessions reference when you give none: each session overrides all of it. */
const BaseAgent = Agent("HarnessAgent", {
  model: "claude-haiku-4-5",
  description: "The agent Alchemy AI sessions reference. Each session runs its own process.",
});

/** The environment sessions run in when you give none. */
const BaseEnvironment = Environment("HarnessEnvironment", {});

/** How often a session's events are read while it works, and while it rests. */
const WORKING: Duration.Input = "1 second";
const RESTING: Duration.Input = "3 seconds";

/** How long one wake-up answers a session's tool calls before it hands off to the next. */
const SLICE = "4 minutes";

/** How many wake-ups in a row may fail before a session is left alone. */
const MAX_FAILURES = 30;

/** The context window a session's usage is measured against when its model's Layer names none. */
const CONTEXT_WINDOW = 200_000;

const messageOf = (cause: unknown): string =>
  typeof cause === "object" && cause !== null && "message" in cause
    ? String((cause as { readonly message: unknown }).message)
    : String(cause);

const failed =
  (doing: string) =>
  (cause: unknown): HarnessError =>
    new HarnessError({ message: `${doing}: ${messageOf(cause)}`, cause });

/** What the harness keeps for itself, beside the sessions Anthropic holds. */
interface Store {
  readonly get: (key: string) => Effect.Effect<string | undefined>;
  readonly put: (key: string, value: string) => Effect.Effect<void>;
  readonly delete: (key: string) => Effect.Effect<void>;
  /** Every key that starts with `prefix`. */
  readonly keys: (prefix: string) => Effect.Effect<ReadonlyArray<string>>;
}

/** Kept for the life of the instance: a host without storage of its own. */
const memoryStore = (): Store => {
  const values = new Map<string, string>();
  return {
    get: (key) => Effect.sync(() => values.get(key)),
    put: (key, value) => Effect.sync(() => void values.set(key, value)),
    delete: (key) => Effect.sync(() => void values.delete(key)),
    keys: (prefix) => Effect.sync(() => [...values.keys()].filter((key) => key.startsWith(prefix))),
  };
};

/** Kept in the storage of the object that hosts the sessions. */
const objectStore = (state: ObjectState["Service"]): Store => {
  const at = (key: string) => `anthropic:${key}`;
  return {
    get: (key) => state.storage.get<string>(at(key)),
    put: (key, value) => state.storage.put(at(key), value),
    delete: (key) => Effect.asVoid(state.storage.delete(at(key))),
    keys: (prefix) =>
      Effect.map(state.storage.list<string>({ prefix: at(prefix) }), (found) =>
        [...found.keys()].map((key) => key.slice("anthropic:".length)),
      ),
  };
};

/** A tool of yours: Anthropic asks for each call, and the harness runs it here. */
interface CustomTool {
  readonly kind: "custom";
  readonly name: string;
  readonly spec: ToolSpec;
  readonly handler: ToolHandler<ToolSpec>;
}

/** A tool Anthropic runs itself, in the session's container. */
interface BuiltInTool {
  readonly kind: "builtin";
  readonly name: string;
}

type Resolved = CustomTool | BuiltInTool;

/** What the harness remembers of a session: its id at Anthropic, and the model it started on. */
interface Started {
  readonly id: string;
  readonly model: string;
}

/** A session's events as far as they were read. */
interface Held {
  events: Array<LogEvent>;
  /** Where the next read starts. Absent when it must start from the first event. */
  cursor: string | undefined;
}

const unsupported = (message: string) => Effect.die(new HarnessError({ message }));

/** The open harness: sessions at Anthropic, and your tools answered from here. */
const makeEngine = (sessions: SessionsClient, options: EngineOptions) =>
  Effect.gen(function* () {
    if (options.grants.length > 0) {
      return yield* unsupported(
        "A process on Claude Managed Agents mentions a binding. Its sessions run in Anthropic's container, which Alchemy's gateway does not reach yet: use the binding from a tool instead.",
      );
    }

    // Every tool is resolved here, where its Layer is provided.
    const tools = new Map<unknown, Resolved>();
    for (const tool of options.tools) {
      if (isCodeMode(tool)) {
        return yield* unsupported(
          "A process on Claude Managed Agents lists AI.CodeMode, which this harness does not run yet. List the tools directly.",
        );
      }
      if (isMcpServer(tool)) {
        return yield* unsupported(
          `A process on Claude Managed Agents mentions the MCP server ${tool.serverName}, which this harness does not connect yet.`,
        );
      }
      if (isToolTag(tool)) {
        const impl = yield* Effect.service(tool as unknown as Context.Key<never, ToolTagService>);
        if (impl.kind === "tool") {
          tools.set(tool, {
            kind: "custom",
            name: tool.toolName,
            spec: impl.spec,
            handler: impl.handler,
          });
        } else if (impl.engine === ENGINE) {
          tools.set(tool, { kind: "builtin", name: (impl.tool as NativeTool).name });
        } else {
          return yield* unsupported(
            `AI.Tool/${tool.toolName} was given ${impl.engine}'s tool, which only runs on that harness. Provide a Managed Agents Layer for it (AnthropicAI.CodingTools) or your own.`,
          );
        }
      } else if (isTool(tool)) {
        const handler: ToolHandler<ToolSpec> =
          toolKind(tool) === "inline"
            ? (tool as { readonly handler: ToolHandler<ToolSpec> }).handler
            : yield* (
                (tool as { readonly impl?: Effect.Effect<ToolHandler<ToolSpec>> }).impl ??
                Effect.service(tool as unknown as Context.Key<never, ToolHandler<ToolSpec>>)
              );
        tools.set(tool, { kind: "custom", name: tool.toolName, spec: tool.spec, handler });
      }
    }
    const custom = new Map<string, CustomTool>(
      [...tools.values()].flatMap((tool) => (tool.kind === "custom" ? [[tool.name, tool]] : [])),
    );

    // Anthropic calls the model itself: a model is its id there.
    const models = new Map<AnyModel, { readonly id: string; readonly size: number }>();
    for (const model of options.models) {
      const service = yield* Effect.service(model as unknown as Context.Key<never, ModelService>);
      if (service.options.id === undefined) {
        return yield* unsupported(
          `The model ${model.modelName} names no Claude model. Back it with AnthropicAI.Model or AIAnthropic.Model.`,
        );
      }
      if (model.middleware.length > 0) {
        return yield* unsupported(
          `The model ${model.modelName} lists middleware. Anthropic runs each round of a Managed Agents session, so nothing here can run it.`,
        );
      }
      models.set(model, {
        id: service.options.id,
        size: service.options.contextWindow ?? CONTEXT_WINDOW,
      });
    }
    const sizes = new Map([...models].map(([model, { size }]) => [model.modelName, size]));

    // Tools and wake-ups run with what the harness was opened with.
    const captured = yield* Effect.context<never>();
    const state = Option.getOrUndefined(yield* Effect.serviceOption(ObjectState));
    const callbacks = Option.getOrUndefined(yield* Effect.serviceOption(Callbacks));
    const store = state === undefined ? memoryStore() : objectStore(state);
    const creating = yield* Semaphore.make(1);

    const startedOf = (name: string) =>
      Effect.map(store.get(`s:${name}`), (stored) =>
        stored === undefined ? undefined : (JSON.parse(stored) as Started),
      );

    const held = new Map<string, Held>();

    /**
     * Read a session's events. Events that were processed keep their place,
     * so a read carries on from the last one. A queued message has no place
     * until the agent reads it: while there is one, every read starts over.
     */
    const refresh = (sessionId: string) =>
      Effect.gen(function* () {
        const log = held.get(sessionId) ?? { events: [], cursor: undefined };
        held.set(sessionId, log);
        const from = log.cursor;
        const fetched = Array.from(
          yield* sessions
            .events(sessionId, {
              order: "asc",
              ...(from === undefined ? {} : { created_at_gte_: from }),
            })
            .pipe(Stream.runCollect),
        ) as unknown as ReadonlyArray<LogEvent>;
        const known =
          from === undefined ? new Set<string>() : new Set(log.events.map((event) => event.id));
        const events = from === undefined ? [] : log.events;
        let queued = false;
        let last = from;
        for (const event of fetched) {
          if (typeof event.processed_at !== "string") queued = true;
          else last = event.processed_at;
          if (!known.has(event.id)) events.push(event);
        }
        log.events = events;
        // A queued event is listed last, without a place: it is read again from the start.
        log.cursor = queued ? undefined : last;
        return events;
      }).pipe(Effect.mapError(failed("Reading the session's events")));

    const answering = new Set<string>();

    /** Run one call of one of your tools, and give the session its result. */
    const answer = (sessionId: string, call: PendingCall) =>
      Effect.gen(function* () {
        const tool = custom.get(call.name);
        const marker = `c:${call.id}`;
        let text: string;
        let isError = false;
        if (tool === undefined) {
          text = `There is no tool named ${call.name}.`;
          isError = true;
        } else if ((yield* store.get(marker)) !== undefined && tool.spec.replay !== "safe") {
          // A call an earlier instance started may have run: it is not run twice.
          text = "The call was interrupted before it finished, and may have run.";
          isError = true;
        } else {
          yield* store.put(marker, "1");
          // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- there is no AI.Sandbox here: a tool that asks for one fails as a defect, which the model is told
          const called = callTool(tool.spec, tool.handler, call.input) as Effect.Effect<
            ToolResult,
            never,
            ToolCall | RuntimeContext
          >;
          const exit = yield* called.pipe(
            Effect.provideService(ToolCall, { conversationId: sessionId, callId: call.id }),
            Effect.exit,
          );
          if (Exit.isSuccess(exit)) {
            text = exit.value.text;
            isError = exit.value.isError;
          } else {
            text = messageOf(exit.cause.pipe(Cause.squash));
            isError = true;
          }
        }
        yield* sessions
          .send(sessionId, [
            {
              type: "user.custom_tool_result",
              custom_tool_use_id: call.id,
              content: [{ type: "text", text: text === "" ? "done" : text }],
              is_error: isError,
            },
          ])
          .pipe(Effect.mapError(failed(`Answering ${call.name}`)));
        yield* store.delete(marker);
      }).pipe(Effect.provideContext(captured as Context.Context<never>));

    const NOTHING: View = read([], undefined);

    /** Read the session, and answer every call of your tools it waits on. */
    const step = (name: string): Effect.Effect<View, HarnessError, RuntimeContext> =>
      Effect.gen(function* () {
        const started = yield* startedOf(name);
        if (started === undefined) return NOTHING;
        const view = read(yield* refresh(started.id), sizes.get(started.model));
        const asked = view.pending.filter((call) => !answering.has(call.id));
        for (const call of asked) answering.add(call.id);
        yield* Effect.forEach(asked, (call) => answer(started.id, call), {
          concurrency: "unbounded",
          discard: true,
        }).pipe(
          // A call that was not answered is asked again by the next read.
          Effect.tapError(() =>
            Effect.sync(() => asked.forEach((call) => answering.delete(call.id))),
          ),
        );
        return view;
      });

    /** How many times each session was given something to do, by name. */
    const kicks = new Map<string, number>();

    /**
     * Read and answer until the session rests. It is done only when nothing
     * was sent since the read that found it resting.
     */
    const pump = (name: string): Effect.Effect<void, HarnessError, RuntimeContext> =>
      Effect.suspend(() => {
        const seen = kicks.get(name);
        return Effect.flatMap(step(name), (view) =>
          view.state.status === "idle" && kicks.get(name) === seen
            ? Effect.void
            : Effect.flatMap(Effect.sleep(WORKING), () => pump(name)),
        );
      });

    let wake: Callback<{ readonly name: string; readonly failures: number }> | undefined;
    const daemons = new Set<string>();

    /** See that the session's tool calls are answered until it rests, whoever is waiting. */
    const kick = (name: string): Effect.Effect<void, HarnessError, RuntimeContext> =>
      Effect.suspend(() => {
        kicks.set(name, (kicks.get(name) ?? 0) + 1);
        if (wake !== undefined) {
          return wake
            .schedule(name, { after: 0, payload: { name, failures: 0 } })
            .pipe(Effect.mapError(failed("Scheduling the session's wake-up")));
        }
        // A host that is never evicted answers from a fiber of its own.
        if (daemons.has(name)) return Effect.void;
        daemons.add(name);
        return pump(name).pipe(
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: MAX_FAILURES }),
          Effect.ignore,
          Effect.ensuring(Effect.sync(() => void daemons.delete(name))),
          Effect.forkDetach,
          Effect.asVoid,
        );
      });

    // An object can be evicted while a session works: its alarm wakes it to answer.
    const setup = Option.getOrUndefined(yield* Effect.serviceOption(InstanceSetup));
    if (callbacks !== undefined && setup !== undefined) {
      setup.add(
        Effect.gen(function* () {
          wake = yield* callbacks.make(
            "anthropic:wake",
            ({ name, failures }: { readonly name: string; readonly failures: number }) =>
              pump(name).pipe(
                Effect.timeoutOption(SLICE),
                Effect.flatMap((done) =>
                  Option.isSome(done)
                    ? Effect.void
                    : wake!.schedule(name, { after: 0, payload: { name, failures: 0 } }),
                ),
                Effect.catch((error) =>
                  failures >= MAX_FAILURES
                    ? Effect.logError(`The session ${name} is left alone: ${error.message}`)
                    : wake!
                        .schedule(name, {
                          after: "10 seconds",
                          payload: { name, failures: failures + 1 },
                        })
                        .pipe(Effect.ignore),
                ),
                Effect.provideContext(captured as Context.Context<RuntimeContext>),
              ),
          );
        }),
      );
    }

    const values: EngineValues = {
      get: (key) => store.get(`v:${key}`),
      put: (key, value) => store.put(`v:${key}`, value),
      delete: (key) => store.delete(`v:${key}`),
    };

    /** What a session of a process runs, in place of the agent's own configuration. */
    const overridesOf = (
      session: { readonly instructions: string; readonly tools: ReadonlyArray<unknown> },
      model: string,
    ): SessionOverrides => {
      const listed = session.tools.flatMap((tool) => {
        const resolved = tools.get(tool);
        return resolved === undefined ? [] : [resolved];
      });
      const builtin = listed.filter((tool) => tool.kind === "builtin");
      return {
        model,
        system: session.instructions,
        tools: [
          ...(builtin.length === 0
            ? []
            : [
                {
                  type: "agent_toolset_20260401",
                  // Only the tools the process mentions, and none of them asks first.
                  default_config: { enabled: false },
                  configs: builtin.map((tool) => ({
                    name: tool.name,
                    enabled: true,
                    permission_policy: { type: "always_allow" },
                  })),
                },
              ]),
          ...listed.flatMap((tool) =>
            tool.kind === "custom"
              ? [
                  {
                    type: "custom",
                    name: tool.name,
                    description: tool.spec.description,
                    input_schema: parametersJsonSchema(tool.spec) as { type: string },
                  },
                ]
              : [],
          ),
        ],
      };
    };

    return {
      values,
      toolName: (tool) => tools.get(tool)?.name ?? (tool as { readonly toolName: string }).toolName,
      session: (name, session): EngineSession => {
        const modelOf = (model: AnyModel) =>
          Effect.suspend(() => {
            const known = models.get(model);
            return known === undefined
              ? Effect.fail(
                  new HarnessError({
                    message: `The model ${model.modelName} is not one this process mentions.`,
                  }),
                )
              : Effect.succeed({ name: model.modelName, id: known.id });
          });

        /** The session at Anthropic, made on first use with the process's prose, tools and model. */
        const open = (sent: Pick<SendOptions, "model"> | undefined) =>
          creating.withPermits(1)(
            Effect.gen(function* () {
              const started = yield* startedOf(name);
              if (started !== undefined) {
                if (sent?.model !== undefined && sent.model.modelName !== started.model) {
                  return yield* new HarnessError({
                    message: `The session ${name} runs on ${started.model}. A Managed Agents session keeps the model it started on.`,
                  });
                }
                return started.id;
              }
              const model = yield* modelOf(sent?.model ?? session.model);
              const created = yield* sessions
                .create({
                  title: name.slice(0, 120),
                  metadata: { "alchemy::session": name.slice(0, 512) },
                  overrides: overridesOf(session, model.id),
                })
                .pipe(Effect.mapError(failed(`Starting the session ${name}`)));
              yield* store.put(
                `s:${name}`,
                JSON.stringify({ id: created.id, model: model.name } satisfies Started),
              );
              return created.id;
            }),
          );

        const submit = (text: string, sent: SendOptions | undefined) =>
          Effect.gen(function* () {
            const id = yield* open(sent);
            const once = sent?.requestId === undefined ? undefined : `r:${name}:${sent.requestId}`;
            if (once !== undefined) {
              const before = yield* store.get(once);
              if (before !== undefined) return { id, message: before };
            }
            const [stored] = yield* sessions
              .send(id, [{ type: "user.message", content: [{ type: "text", text }] }])
              .pipe(Effect.mapError(failed(`Sending to the session ${name}`)));
            const message = (stored as { readonly id?: string } | undefined)?.id ?? "";
            if (once !== undefined) yield* store.put(once, message);
            // The message is queued, and has no place among the events yet.
            const log = held.get(id);
            if (log !== undefined) log.cursor = undefined;
            yield* kick(name);
            return { id, message };
          });

        const stateOf = (view: View): SessionState => view.state;

        return {
          exists: Effect.map(startedOf(name), (started) => started !== undefined),
          open,
          send: (text, sent) => Effect.asVoid(submit(text, sent)),
          // Anthropic queues a message sent while the agent works, and the agent reads it next.
          steer: (text, sent) => Effect.asVoid(submit(text, sent)),
          // A message Anthropic holds cannot be taken back.
          withdraw: () => Effect.void,
          prompt: (text, sent) =>
            Effect.gen(function* () {
              const { message } = yield* submit(text, sent);
              const view = yield* step(name).pipe(
                Effect.repeat({
                  schedule: Schedule.spaced(WORKING),
                  until: (view) => view.state.status === "idle" && view.read.has(message),
                }),
              );
              if (view.state.stopReason === "error") {
                return yield* new HarnessError({
                  message: view.state.error ?? `The session ${name} failed.`,
                });
              }
              return { text: view.answer };
            }),
          interrupt: Effect.flatMap(startedOf(name), (started) =>
            started === undefined
              ? Effect.void
              : sessions
                  .send(started.id, [{ type: "user.interrupt" }])
                  .pipe(Effect.asVoid, Effect.mapError(failed(`Interrupting the session ${name}`))),
          ),
          events: (options) =>
            Stream.unwrap(
              Effect.map(startedOf(name), (started) => {
                if (started === undefined) {
                  return Stream.make<[SessionEvent, SessionEvent]>(
                    { type: "status", status: "idle", queued: [] },
                    { type: "live", text: "", tools: [] },
                  );
                }
                let seen = options?.after ?? 0;
                let last: string | undefined;
                let lastLive: string | undefined;
                let pause: Duration.Input | undefined;
                const tick = Effect.gen(function* () {
                  if (pause !== undefined) yield* Effect.sleep(pause);
                  const view = yield* step(name);
                  pause = view.state.status === "working" ? WORKING : RESTING;
                  const events: Array<SessionEvent> = [];
                  const { live: _, ...standing } = stateOf(view);
                  const status: SessionEvent = { type: "status", ...standing };
                  const key = JSON.stringify(status);
                  // The first event is the status. After that a change of status
                  // follows the items stored with it, so `idle` comes after the answer.
                  const first = last === undefined;
                  const changed = key !== last;
                  last = key;
                  if (first) events.push(status);
                  for (const entry of view.entries) {
                    if (entry.seq <= seen) continue;
                    events.push({ type: "item", ...entry });
                    seen = entry.seq;
                  }
                  const liveKey = JSON.stringify(view.live);
                  if (liveKey !== lastLive) events.push({ type: "live", ...view.live });
                  lastLive = liveKey;
                  if (changed && !first) events.push(status);
                  return events;
                });
                return Stream.fromEffectRepeat(tick).pipe(Stream.flattenIterable);
              }),
            ),
          state: Effect.map(step(name), stateOf),
          history: (options) =>
            Effect.map(step(name), (view) => {
              const take = options?.take ?? 50;
              const descending = options?.order === "desc";
              const after = options?.after;
              const ordered = descending ? view.entries.toReversed() : view.entries;
              const items = ordered
                .filter(
                  ({ seq }) => after === undefined || (descending ? seq < after : seq > after),
                )
                .slice(0, take);
              const lastItem = items.at(-1);
              return {
                items,
                ...(items.length === take && lastItem !== undefined ? { next: lastItem.seq } : {}),
              };
            }),
          delete: Effect.gen(function* () {
            const started = yield* startedOf(name);
            if (started === undefined) return;
            // A session that is working is stopped first. One that rests ignores it.
            yield* sessions.send(started.id, [{ type: "user.interrupt" }]).pipe(Effect.ignore);
            yield* sessions
              .delete(started.id)
              .pipe(Effect.mapError(failed(`Deleting the session ${name}`)));
            held.delete(started.id);
            for (const key of yield* store.keys(`r:${name}:`)) yield* store.delete(key);
            // The name goes last: until then it still finds the session.
            yield* store.delete(`s:${name}`);
          }),
        };
      },
    } satisfies Engine;
  });

/**
 * Runs processes on Claude Managed Agents: provides `AI.Harness`. Each
 * session of a process is one Managed Agents session. Anthropic runs the
 * model and the container; the host that provides this Layer holds only
 * each session's id, and runs your tools.
 *
 * A process's prose is the session's system prompt, and its model is the
 * Claude model the session runs on. What it mentions becomes the session's
 * tools: a coding tool (`AI.Bash`, provided by `AnthropicAI.CodingTools`)
 * is one Anthropic runs in the container, and a tool of yours is a custom
 * tool. When the agent calls one, the session waits, the host runs the
 * tool's handler with its own bindings, and sends back the result. No
 * credential of yours reaches Anthropic.
 *
 * On a host with objects (`AICloudflare.DurableObjectSessions`) the session's
 * object keeps its alarm armed while the session works, so a tool call is
 * answered after the object was evicted. A session keeps the prose, tools
 * and model it started with.
 *
 * Not run here yet: `AI.McpServer`, `AI.CodeMode`, bindings mentioned in
 * prose, and model middleware. A process that uses one fails when its
 * harness opens, and says which.
 *
 * ### Running a process
 * **Example:** A process on Managed Agents, in a Durable Object per session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as AnthropicAI from "@alchemy.run/anthropic/AI";
 * import * as Layer from "effect/Layer";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 * const SmartLive = AnthropicAI.Model(Smart, { model: "claude-opus-5-5" });
 *
 * const Harness = Layer.mergeAll(
 *   AnthropicAI.HarnessLive,
 *   AnthropicAI.CodingTools,
 *   AI.DefaultModel(Smart),
 *   SmartLive,
 * );
 *
 * export const EngineerSessions = AICloudflare.DurableObjectSessions(
 *   EngineerLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * ### Choosing the container
 * **Example:** Sessions with no network but the package registries
 * ```typescript
 * const Locked = Anthropic.Environment("Locked", {
 *   networking: { type: "limited", allowPackageManagers: true },
 * });
 *
 * const Harness = AnthropicAI.Harness({ environment: Locked });
 * ```
 *
 * @layer
 * @provides AI.Harness
 */
export const Harness = (options: HarnessOptions = {}): Layer.Layer<AiHarness, never, Providers> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const agent = options.agent ?? BaseAgent;
      const environment = options.environment ?? BaseEnvironment;
      // Declared here, so the stack that deploys the host deploys them too.
      if (options.agent === undefined) yield* BaseAgent;
      if (options.environment === undefined) yield* BaseEnvironment;
      const sessions = yield* CreateSession(agent, environment);
      return makeHarness<never>("anthropic", (opened) => makeEngine(sessions, opened));
    }),
  ).pipe(Layer.provide(CreateSessionHttp));

/**
 * Runs processes on Claude Managed Agents, in a default environment:
 * {@link Harness} with no options.
 *
 * @layer
 * @provides AI.Harness
 */
export const HarnessLive: Layer.Layer<AiHarness, never, Providers> = Harness();
