import type * as agents from "@distilled.cloud/anthropic/unstable/beta_agents";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";

/** An agent as the API reports it: one version of its model, prompt and tools. */
export type AgentInfo = agents.BetaManagedAgentsAgent;

/** Read one agent's configuration and its past versions. */
export interface AgentClient {
  /** The agent's latest version, or the version you name. */
  get(version?: number): Effect.Effect<AgentInfo, agents.GetAgentError, RuntimeContext>;
  /** Every version of the agent, newest first, read page by page as the stream is pulled. */
  versions(): Stream.Stream<AgentInfo, agents.ListAgentVersionsError, RuntimeContext>;
}

/**
 * Read an {@link Agent}'s configuration from your own code: show which
 * model and tools a session will run with, or pick an earlier version to
 * pin a session to.
 *
 * Every change to an agent makes a new version. A session runs the latest
 * unless you pass `agentVersion` to `CreateSession`.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Reading an agent
 * **Example:** The version a new session would run
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const coder = yield* Anthropic.ReadAgent(Coder);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const agent = yield* coder.get();
 *         return yield* HttpServerResponse.json({ version: agent.version, model: agent.model });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadAgentHttp)),
 * ) {}
 * ```
 *
 * **Example:** List its versions
 * ```typescript
 * const versions = yield* coder.versions().pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Agent
 */
export interface ReadAgent extends Binding.Service<
  ReadAgent,
  "Anthropic.ReadAgent",
  (agent: Agent) => Effect.Effect<AgentClient>
> {}

export const ReadAgent = Binding.Service<ReadAgent>("Anthropic.ReadAgent");
