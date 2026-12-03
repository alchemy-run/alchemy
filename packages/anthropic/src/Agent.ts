import * as agents from "@distilled.cloud/anthropic/unstable/beta_agents";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { toWire, type Camelize } from "./internal/Case.ts";
import {
  findOwned,
  hasAnyAlchemyMetadata,
  hasOwnershipMetadata,
  MANAGED_AGENTS_BETA,
  metadataPatch,
  ownershipMetadata,
  physicalName,
  userMetadata,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** A model id, or a model with its speed, effort and inference region. */
export type AgentModel = Camelize<agents.BetaManagedAgentsModelParams>;
/** A built-in toolset, an MCP toolset, or a custom tool your application runs. */
export type AgentTool = Camelize<agents.BetaManagedAgentsAgentToolParams>;
/** A remote MCP server the agent connects to. */
export type AgentMcpServer = Camelize<agents.BetaManagedAgentsURLMCPServerParams>;
/** An Anthropic or custom skill, optionally pinned to a version. */
export type AgentSkill = Camelize<agents.BetaManagedAgentsSkillParams>;
/** How the agent delegates to other agents. */
export type AgentMultiagent = Camelize<agents.BetaManagedAgentsMultiagentParams>;
/** The principal the agent's runs execute as. */
export type AgentExecutionIdentity = Camelize<agents.BetaManagedAgentsExecutionIdentityParams>;

export interface AgentProps {
  /**
   * Human-readable name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates the agent in place.
   */
  name?: string;
  /**
   * The model that runs the agent: a model id such as `claude-opus-5-5`, or
   * `{ id, speed, effort, inferenceGeo }` for more control.
   */
  model: AgentModel;
  /** What the agent does. */
  description?: string;
  /** The system prompt. */
  system?: string;
  /**
   * The tools the agent may use: the built-in toolset
   * (`agent_toolset_20260401`), MCP toolsets, and custom tools. At most 256
   * across all toolsets.
   * @default []
   */
  tools?: AgentTool[];
  /**
   * Remote MCP servers, at most 20. Each must be referenced by an
   * `mcp_toolset` in `tools`. Credentials come from a vault at session
   * time, never from the agent.
   * @default []
   */
  mcpServers?: AgentMcpServer[];
  /**
   * Skills loaded into the agent's sessions.
   * @default []
   */
  skills?: AgentSkill[];
  /**
   * Your own key-value metadata. Alchemy adds four keys of its own, so at
   * most 12 pairs; keys up to 64 characters, values up to 512.
   */
  metadata?: Record<string, string>;
  /** Multiagent orchestration. Omit for a single-threaded agent. */
  multiagent?: AgentMultiagent;
  /**
   * The principal runs execute as.
   * @default { type: "service_account" }
   */
  executionIdentity?: AgentExecutionIdentity;
}

export interface AgentAttributes {
  /** The agent's id (`agent_…`). Sessions and deployments reference it. */
  agentId: string;
  /**
   * The agent's current version. Starts at 1 and increments each time the
   * configuration changes. Sessions already running keep the version they
   * started with.
   */
  version: number;
  /** The agent's name. */
  name: string;
  /** The id of the model the agent runs. */
  model: string;
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the agent was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link Agent.lookup}: find an agent this stack doesn't manage by its id. */
export interface AgentLookup {
  /** The agent's id (`agent_…`). */
  agentId: string;
}

export interface Agent extends Resource<
  "Anthropic.Agent",
  AgentProps,
  AgentAttributes,
  never,
  Providers,
  AgentLookup
> {}

/**
 * A Claude Managed Agent: a reusable, versioned configuration of a model,
 * a system prompt, tools, MCP servers and skills. An agent does nothing by
 * itself; you start a session that references it, together with an
 * {@link Environment} to run in.
 *
 * Every change to an agent's configuration creates a new version. Sessions
 * already running keep the version they started with.
 *
 * :::caution
 * The API cannot delete an agent, only archive it. Destroying the stack
 * archives the agent: it becomes read-only, new sessions cannot reference
 * it, and sessions already running continue.
 * :::
 *
 * Alchemy stamps its stack, stage and logical ID into the agent's metadata
 * to recognise the agents it owns.
 * @see https://platform.claude.com/docs/en/managed-agents/agent-setup
 *
 * ### Creating an Agent
 * **Example:** A coding agent with the built-in tools
 * ```typescript
 * const agent = yield* Anthropic.Agent("Coder", {
 *   model: "claude-opus-5-5",
 *   system: "You are a helpful coding assistant. Write clean, well-documented code.",
 *   tools: [{ type: "agent_toolset_20260401" }],
 * });
 * ```
 *
 * **Example:** A faster model at lower effort
 * ```typescript
 * const agent = yield* Anthropic.Agent("Triage", {
 *   model: { id: "claude-haiku-5-5", effort: "low" },
 *   system: "Label each incoming issue with one of: bug, feature, question.",
 * });
 * ```
 *
 * ### Tools
 * **Example:** Turn off web access and ask before running commands
 * ```typescript
 * const agent = yield* Anthropic.Agent("Reviewer", {
 *   model: "claude-opus-5-5",
 *   tools: [
 *     {
 *       type: "agent_toolset_20260401",
 *       configs: [
 *         { name: "web_fetch", enabled: false },
 *         { name: "web_search", enabled: false },
 *         { name: "bash", permissionPolicy: { type: "always_ask" } },
 *       ],
 *     },
 *   ],
 * });
 * ```
 *
 * **Example:** A custom tool your application runs
 * ```typescript
 * const agent = yield* Anthropic.Agent("Support", {
 *   model: "claude-opus-5-5",
 *   tools: [
 *     {
 *       type: "custom",
 *       name: "lookup_order",
 *       description: "Look up an order by its id and return its status.",
 *       inputSchema: {
 *         type: "object",
 *         properties: { order_id: { type: "string" } },
 *         required: ["order_id"],
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * ### MCP servers
 * The agent declares the server; the token comes from a {@link Vault} when a
 * session starts.
 *
 * **Example:** An agent that uses Linear
 * ```typescript
 * const agent = yield* Anthropic.Agent("Planner", {
 *   model: "claude-opus-5-5",
 *   mcpServers: [{ type: "url", name: "linear", url: "https://mcp.linear.app/mcp" }],
 *   tools: [{ type: "mcp_toolset", mcpServerName: "linear" }],
 * });
 * ```
 *
 * ### Skills
 * **Example:** A custom skill and one of Anthropic's
 * ```typescript
 * const reports = yield* Anthropic.Skill("Reports", { dir: "./skills/quarterly-report" });
 * const agent = yield* Anthropic.Agent("Analyst", {
 *   model: "claude-opus-5-5",
 *   tools: [{ type: "agent_toolset_20260401" }],
 *   skills: [
 *     { type: "custom", skillId: reports.skillId },
 *     { type: "anthropic", skillId: "xlsx" },
 *   ],
 * });
 * ```
 *
 * ### Looking up an existing agent
 * `Agent.lookup` references an agent Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or archived.
 *
 * **Example:** Schedule an agent created in the Console
 * ```typescript
 * const agent = Anthropic.Agent.lookup({ agentId: "agent_011CZkYpogX7uDKUyvBTophP" });
 * ```
 *
 * @resource
 * @product Agent
 */
export const Agent = Resource<Agent>("Anthropic.Agent");

const toAttributes = (agent: agents.BetaManagedAgentsAgent): AgentAttributes => ({
  agentId: agent.id,
  version: agent.version,
  name: agent.name,
  model: String(agent.model.id),
  metadata: userMetadata(agent.metadata),
  createdAt: agent.created_at,
});

/** A live agent by id; `undefined` when it is missing or archived. */
const observeAgent = (agentId: string) =>
  agents.getAgent({ agent_id: agentId, anthropicBeta: MANAGED_AGENTS_BETA }).pipe(
    Effect.map((agent): agents.BetaManagedAgentsAgent | undefined =>
      agent.archived_at === null ? agent : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** The agent a run that crashed before saving state left behind, if any. */
const findOwnedAgent = (id: string, instanceId: string) =>
  findOwned(id, instanceId, agents.listAgents.items({ anthropicBeta: MANAGED_AGENTS_BETA }));

export const AgentProvider = () =>
  Provider.effect(
    Agent,
    Effect.gen(function* () {
      return {
        stables: ["agentId", "createdAt"],
        lookup: Effect.fn(function* ({ agentId }) {
          const agent = yield* observeAgent(agentId);
          return agent === undefined ? undefined : toAttributes(agent);
        }),
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const agent =
            output !== undefined
              ? yield* observeAgent(output.agentId)
              : yield* findOwnedAgent(id, instanceId);
          if (agent === undefined) return undefined;
          const attrs = toAttributes(agent);
          const ours =
            output !== undefined || (yield* hasOwnershipMetadata(id, instanceId, agent.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const name = yield* physicalName(id, news.name, 256);
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };
          const configuration = {
            name,
            model: toWire(news.model) as agents.BetaManagedAgentsModelParams,
            description: news.description ?? null,
            system: news.system ?? null,
            tools: toWire(news.tools ?? []) as agents.CreateAgentRequestToolsList,
            mcp_servers: toWire(news.mcpServers ?? []) as agents.CreateAgentRequestMcpServersList,
            skills: toWire(news.skills ?? []) as agents.CreateAgentRequestSkillsList,
            multiagent: (toWire(news.multiagent) ??
              null) as agents.BetaManagedAgentsMultiagentParams | null,
            execution_identity: (toWire(news.executionIdentity) ??
              null) as agents.BetaManagedAgentsExecutionIdentityParams | null,
          };

          // Observe — the id in state, else an agent a crashed run stamped.
          const observed =
            output !== undefined
              ? yield* observeAgent(output.agentId)
              : yield* findOwnedAgent(id, instanceId);

          // Ensure
          if (observed === undefined) {
            yield* session.note(`Creating agent ${name}...`);
            const created = yield* agents.createAgent({
              anthropicBeta: MANAGED_AGENTS_BETA,
              ...configuration,
              metadata,
            });
            return toAttributes(created);
          }

          // Sync — the update replaces the whole configuration. The API
          // stores a new version only when something differs from the
          // current one, so sending an unchanged configuration is a no-op.
          const updated = yield* agents.updateAgent({
            anthropicBeta: MANAGED_AGENTS_BETA,
            agent_id: observed.id,
            ...configuration,
            metadata: metadataPatch(observed.metadata, metadata),
          });
          return toAttributes(updated);
        }),
        // The API has no delete for agents: archiving is as gone as one gets.
        delete: Effect.fn(function* ({ output }) {
          yield* agents
            .archiveAgent({ agent_id: output.agentId, anthropicBeta: MANAGED_AGENTS_BETA })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            agents.listAgents.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
          );
          return Array.from(all)
            .filter((agent) => hasAnyAlchemyMetadata(agent.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );
