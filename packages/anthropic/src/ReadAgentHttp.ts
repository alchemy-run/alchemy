import * as agents from "@distilled.cloud/anthropic/unstable/beta_agents";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import { ReadAgent, type AgentClient } from "./ReadAgent.ts";

/**
 * HTTP implementation of {@link ReadAgent}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const coder = yield* Anthropic.ReadAgent(Coder);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadAgentHttp))
 * ```
 *
 * @layer
 * @product Agent
 * @provides Anthropic.ReadAgent
 */
export const ReadAgentHttp = Layer.succeed(
  ReadAgent,
  Effect.fn("Anthropic.ReadAgent")(function* (agent: Agent) {
    const auth = yield* bindAnthropic;
    const agentId = yield* (agent.agentId as Output.Output<string, never>).asEffect();
    const client: AgentClient = {
      get: (version) =>
        Effect.flatMap(agentId, (agent_id) =>
          auth.authorize(
            agents.getAgent({ agent_id, version, anthropicBeta: MANAGED_AGENTS_BETA }),
          ),
        ),
      versions: () =>
        Stream.unwrap(
          Effect.map(agentId, (agent_id) =>
            auth.authorizeStream(
              agents.listAgentVersions.items({ agent_id, anthropicBeta: MANAGED_AGENTS_BETA }),
            ),
          ),
        ),
    };
    return client;
  }),
);
