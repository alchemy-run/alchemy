/**
 * `AI.Harness` on Claude Managed Agents, on Anthropic's own API.
 *
 * @module
 */
import * as Anthropic from "@alchemy.run/anthropic";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as CodingToolTags from "../CodingTools.ts";
import { HarnessError, makeHarness, type Harness } from "../Harness.ts";
import {
  MANAGED_AGENTS_ENGINE,
  managedAgentsEngine,
  type ManagedAgentsAgent,
  type ManagedAgentsClient,
  type ManagedAgentsEvent,
  type ManagedAgentsPlatform,
} from "../internal/ManagedAgents.ts";
import type { List } from "../Middleware.ts";
import type { ModelClass, ModelOptions as HarnessModelOptions } from "../Model.ts";
import type { ToolTagClass } from "../Tool.ts";

const PLATFORM: ManagedAgentsPlatform = {
  harness: "AIAnthropic.ManagedAgentsHarness",
  codingTools: "AIAnthropic.ManagedAgentsCodingTools",
  where: "in the session's container",
  model:
    "has no id at Anthropic. Claude Managed Agents calls the model itself: provide it with AIAnthropic.ManagedAgentsModel or AIAnthropic.Model.",
  noSandbox:
    "Claude Managed Agents runs each session in a container of Anthropic's, which your tools cannot reach. Provide an AI.Sandboxes Layer for the tools that need files or a shell of their own.",
};

/** How often a session's newest events are read while something waits for one. */
const POLL = "1 second";

/** How many of a session's newest events one read looks at. */
const RECENT = 50;

/** A session's title holds this many characters: a longer name keeps its end. */
const TITLE = 120;

const native = <Self>(tag: ToolTagClass<Self, string>): Layer.Layer<Self> =>
  tag.native(MANAGED_AGENTS_ENGINE, tag.toolName);

/**
 * A Layer for every tool in `AI.CodingTools`: Claude's own `bash`, `read`,
 * `edit`, `write`, `grep` and `glob`. Anthropic runs them in the session's
 * container, never in your program.
 *
 * @layer
 * @provides AI.Bash, AI.Read, AI.Edit, AI.Write, AI.Grep, AI.Glob
 */
export const ManagedAgentsCodingTools = Layer.mergeAll(
  native(CodingToolTags.Bash),
  native(CodingToolTags.Read),
  native(CodingToolTags.Edit),
  native(CodingToolTags.Write),
  native(CodingToolTags.Grep),
  native(CodingToolTags.Glob),
);

/** Which of Claude's models runs a session. */
export interface ManagedAgentsModelOptions extends Omit<HarnessModelOptions, "id"> {
  /** The model's id at Anthropic, e.g. `"claude-opus-5-5"`. */
  readonly model: string;
}

/**
 * Back a model with one of Claude's, for processes that run on Claude
 * Managed Agents. Anthropic calls the model itself, so there is no key to
 * give and no `LanguageModel` behind it. A model that another harness runs
 * too is `AIAnthropic.Model`, which works on both.
 *
 * **Example:** A model for Managed Agents
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 *
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = AIAnthropic.ManagedAgentsModel(Smart, { model: "claude-opus-5-5" });
 * ```
 *
 * @layer
 * @provides AI.Model
 */
export const ManagedAgentsModel = <Self, const Ms extends List = List>(
  model: ModelClass<Self, string, Ms>,
  { model: id, ...options }: ManagedAgentsModelOptions,
) =>
  model.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      Effect.die(
        new HarnessError({
          message: `The model ${model.modelName} was given to AIAnthropic.ManagedAgentsModel, which only runs on Claude Managed Agents. Use AIAnthropic.Model to run it on another harness.`,
        }),
      ),
    ),
    { contextWindow: 200_000, ...options, id },
  );

const failed = (cause: { readonly message?: unknown }) =>
  new HarnessError({ message: String(cause.message), cause });

/** `Anthropic.CreateSession`'s sessions, as the engine calls them. */
const clientOf = (sessions: Anthropic.SessionsClient): ManagedAgentsClient<HarnessError> => {
  // A session runs its process's prose, tools and model in place of its
  // agent's, so an "agent" here is what a session overrides with.
  const agents = new Map<string, ManagedAgentsAgent>();
  const titleOf = (title: string) => title.slice(-TITLE);
  /** The session's newest events, newest first. */
  const recent = (id: string) =>
    sessions.events(id, { order: "desc", limit: RECENT }).pipe(
      Stream.take(RECENT),
      Stream.runCollect,
      Effect.map((events) => Array.from(events) as unknown as ReadonlyArray<ManagedAgentsEvent>),
      Effect.mapError(failed),
    );
  return {
    agent: (agent) =>
      Effect.sync(() => {
        agents.set(agent.name, agent);
        return agent.name;
      }),
    create: ({ agent, title }) =>
      Effect.suspend(() => {
        const config = agents.get(agent);
        return sessions.create({
          ...(title === undefined ? {} : { title: titleOf(title) }),
          ...(config === undefined
            ? {}
            : {
                overrides: {
                  model: config.model,
                  ...(config.system === undefined ? {} : { system: config.system }),
                  tools: config.tools ?? [],
                } as Anthropic.SessionOverrides,
              }),
        });
      }).pipe(
        Effect.map((session) => session.id),
        Effect.mapError(failed),
      ),
    find: ({ title }) =>
      sessions.list().pipe(
        Stream.filter((session) => session.title === titleOf(title)),
        Stream.runHead,
        Effect.map((found) => (found._tag === "Some" ? found.value.id : undefined)),
        Effect.mapError(failed),
      ),
    status: (id) =>
      sessions.get(id).pipe(
        Effect.map((session) => session?.status),
        Effect.mapError(failed),
      ),
    send: (id, events) =>
      sessions.send(id, events as unknown as ReadonlyArray<Anthropic.SessionEventParams>).pipe(
        Effect.map((stored) => stored as unknown as ReadonlyArray<ManagedAgentsEvent>),
        Effect.mapError(failed),
      ),
    list: (id) =>
      sessions.events(id).pipe(
        Stream.map((event) => event as unknown as ManagedAgentsEvent),
        Stream.mapError(failed),
      ),
    // The binding reads events a page at a time: what happens next is what
    // a read finds newer than the last one did.
    follow: (id) =>
      Stream.unwrap(
        Effect.map(recent(id), (first) => {
          let newest = first[0]?.id;
          const next: Effect.Effect<
            ReadonlyArray<ManagedAgentsEvent>,
            HarnessError,
            RuntimeContext
          > = Effect.map(recent(id), (events) => {
            const known = events.findIndex((event) => event.id === newest);
            const fresh = (known === -1 ? events : events.slice(0, known)).toReversed();
            newest = events[0]?.id ?? newest;
            return fresh;
          });
          return Stream.fromEffectSchedule(next, Schedule.spaced(POLL)).pipe(
            Stream.flatMap((events) => Stream.fromIterable(events)),
          );
        }),
      ),
    delete: (id) => Effect.mapError(sessions.delete(id), failed),
  };
};

/** Options of {@link ManagedAgentsHarness}. */
export interface ManagedAgentsHarnessOptions extends Anthropic.CreateSessionProps {
  /**
   * The environment every session's container is made from: its network
   * access and its packages.
   * @default an `Anthropic.Environment` with unrestricted networking
   */
  readonly environment?: Effect.Effect<Anthropic.Environment, never, Anthropic.Providers>;
  /**
   * The agent every session references. A session runs its process's prose,
   * tools and model in place of this agent's, so only what a process cannot
   * say is read from it: its skills and its execution identity.
   * @default an `Anthropic.Agent` with no prompt and no tools
   */
  readonly agent?: Effect.Effect<Anthropic.Agent, never, Anthropic.Providers>;
}

/** The agent sessions reference when you give none: each session overrides all of it. */
const BaseAgent = Anthropic.Agent("HarnessAgent", {
  model: "claude-haiku-4-5",
  description: "The agent Alchemy AI sessions reference. Each session runs its own process.",
});

/** The environment sessions run in when you give none. */
const BaseEnvironment = Anthropic.Environment("HarnessEnvironment", {});

/**
 * Run processes on Claude Managed Agents: Claude's own agent loop, run by
 * Anthropic. The transcript, the queue and the turn are kept by the
 * service, so a host that restarts finds a turn where it stands.
 *
 * Claude's coding tools (`AIAnthropic.ManagedAgentsCodingTools`) run in the
 * session's container, which Anthropic makes from `environment`. Everything
 * else a process mentions runs in your program, with its bindings, when the
 * model calls it: your own tools (`AI.Tool`), the tools of an MCP server
 * (`AI.McpServer`), and the programs of `AI.CodeMode(...)`. Every model must
 * have an id at Anthropic (`AIAnthropic.ManagedAgentsModel`,
 * `AIAnthropic.Model`).
 *
 * The container is Anthropic's: your tools cannot run a command in it, so
 * this Layer provides no `AI.Sandboxes`. A tool that uses `AI.Sandbox` gets
 * the sandbox of an `AI.Sandboxes` Layer you provide beside it, which is a
 * machine of its own and never sees the files Claude's tools wrote. Files
 * reach Claude's container as what a session is given: `vaults` for
 * credentials and `memoryStores` for files that outlive a session.
 *
 * A session's model is fixed by its first message, and a session keeps the
 * prose and tools it started with. Provide an `AI.HarnessStorage` Layer
 * wherever a host can restart.
 *
 * **Example:** A process on Claude Managed Agents
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart } from "./Models.ts";
 *
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(AIAnthropic.ManagedAgentsCodingTools, AI.DefaultModel(Smart)).pipe(
 *       Layer.provideMerge(
 *         Layer.mergeAll(
 *           AIAnthropic.ManagedAgentsHarness(),
 *           AIAnthropic.ManagedAgentsModel(Smart, { model: "claude-opus-5-5" }),
 *         ),
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * **Example:** Sessions with no network but the package registries
 * ```typescript
 * import * as AIAnthropic from "@alchemy.run/ai/Anthropic";
 * import * as Anthropic from "@alchemy.run/anthropic";
 *
 * const Locked = Anthropic.Environment("Locked", {
 *   networking: { type: "limited", allowPackageManagers: true },
 * });
 *
 * export const Harness = AIAnthropic.ManagedAgentsHarness({ environment: Locked });
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @peer @alchemy.run/anthropic
 */
export const ManagedAgentsHarness = ({
  agent = BaseAgent,
  environment = BaseEnvironment,
  ...given
}: ManagedAgentsHarnessOptions = {}): Layer.Layer<Harness, never, Anthropic.Providers> =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Declared here, so the stack that deploys the host deploys them too.
      const sessions = clientOf(
        yield* Anthropic.CreateSession(yield* agent, yield* environment, given),
      );
      return makeHarness<never>(MANAGED_AGENTS_ENGINE, (options) =>
        managedAgentsEngine(sessions, PLATFORM, options),
      );
    }),
  ).pipe(Layer.provide(Anthropic.CreateSessionHttp));
