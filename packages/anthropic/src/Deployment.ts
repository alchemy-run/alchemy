import * as deployments from "@distilled.cloud/anthropic/unstable/beta_deployments";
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

/** An event sent to each session as it starts: a user message, an outcome to work toward, or system context. */
export type DeploymentInitialEvent =
  Camelize<deployments.BetaManagedAgentsDeploymentInitialEventParams>;
/** A GitHub repository, uploaded file or memory store mounted into each session. */
export type DeploymentResource = Camelize<deployments.BetaManagedAgentsSessionResourceParams>;
/** A spend ceiling for each session. */
export type DeploymentBudget = Camelize<deployments.BetaManagedAgentsBudgetLimit>;

export interface DeploymentProps {
  /**
   * Human-readable name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. Renaming updates the deployment in place.
   */
  name?: string;
  /** What the deployment does. */
  description?: string;
  /**
   * The agent to run. An id alone pins the agent's latest version at
   * deploy time; pass `{ id, version }` from the `Agent` resource so the
   * deployment follows the agent whenever its configuration changes.
   */
  agent: string | { id: string; version?: number };
  /** Id of the environment sessions run in (`env_…`). */
  environment: string;
  /**
   * Ids of the vaults whose credentials sessions may use. At most 50.
   * @default []
   */
  vaults?: string[];
  /**
   * Events sent to each session as it starts: what the agent should do.
   * Between 1 and 50.
   */
  initialEvents: DeploymentInitialEvent[];
  /**
   * Repositories, files and memory stores mounted into each session.
   * @default []
   */
  resources?: DeploymentResource[];
  /** Your own key-value metadata. Alchemy adds four keys of its own. */
  metadata?: Record<string, string>;
  /**
   * When the deployment runs by itself: a 5-field cron expression and an
   * IANA timezone. Omit for a deployment that only runs when asked to.
   */
  schedule?: {
    /** Minute, hour, day of month, month, day of week: `0 9 * * 1-5` is weekdays at 9am. */
    expression: string;
    /** IANA timezone, e.g. `America/Los_Angeles` or `UTC`. */
    timezone: string;
  };
  /**
   * Spend ceiling for each session. Omit to leave sessions uncapped.
   */
  budget?: DeploymentBudget;
  /**
   * Whether the deployment is paused. A paused deployment keeps its
   * schedule but starts no sessions.
   * @default false
   */
  paused?: boolean;
}

export interface DeploymentAttributes {
  /** The deployment's id. */
  deploymentId: string;
  /** The deployment's name. */
  name: string;
  /** Id of the agent the deployment runs. */
  agentId: string;
  /** The agent version the deployment is pinned to. */
  agentVersion: number;
  /** Id of the environment sessions run in. */
  environmentId: string;
  /** `active`, or `paused` when paused by you or by a failed run. */
  status: "active" | "paused";
  /** Your metadata, without Alchemy's ownership stamp. */
  metadata: Record<string, string>;
  /** When the deployment was created, RFC 3339. */
  createdAt: string;
}

export interface Deployment extends Resource<
  "Anthropic.Deployment",
  DeploymentProps,
  DeploymentAttributes,
  never,
  Providers
> {}

/**
 * A Claude Managed Agents deployment: an agent bound to everything it needs
 * to run unattended. It names the environment, the vaults, the resources to
 * mount, the events that start each session, and optionally a cron schedule.
 * Each run starts a new session.
 *
 * :::caution
 * A scheduled deployment starts sessions, and spends tokens, with nobody
 * asking. Set a `budget`, and destroy or pause the deployments of stages
 * you no longer use.
 * :::
 *
 * :::caution
 * The API cannot delete a deployment, only archive it. Destroying the stack
 * archives the deployment, which stops its schedule.
 * :::
 *
 * Alchemy stamps its stack, stage and logical ID into the deployment's
 * metadata to recognise the deployments it owns.
 * @see https://platform.claude.com/docs/en/managed-agents/overview
 *
 * ### Creating a Deployment
 * **Example:** An agent that runs when asked to
 * ```typescript
 * const agent = yield* Anthropic.Agent("Triage", {
 *   model: "claude-opus-5-5",
 *   system: "Label each open issue with one of: bug, feature, question.",
 *   tools: [{ type: "agent_toolset_20260401" }],
 * });
 * const environment = yield* Anthropic.Environment("Sandbox", {});
 *
 * const deployment = yield* Anthropic.Deployment("Triage", {
 *   agent: { id: agent.agentId, version: agent.version },
 *   environment: environment.environmentId,
 *   initialEvents: [
 *     { type: "user.message", content: [{ type: "text", text: "Triage the open issues." }] },
 *   ],
 * });
 * ```
 *
 * ### Scheduling
 * **Example:** Every weekday at 9am, capped at $5 a run
 * ```typescript
 * const deployment = yield* Anthropic.Deployment("DailyReport", {
 *   agent: { id: agent.agentId, version: agent.version },
 *   environment: environment.environmentId,
 *   initialEvents: [
 *     { type: "user.message", content: [{ type: "text", text: "Write the daily report." }] },
 *   ],
 *   schedule: { expression: "0 9 * * 1-5", timezone: "America/Los_Angeles" },
 *   budget: { type: "limit", maxListCost: { currency: "USD", amount: "500" } },
 * });
 * ```
 *
 * **Example:** Pause a schedule without losing it
 * ```typescript
 * const deployment = yield* Anthropic.Deployment("DailyReport", {
 *   agent: { id: agent.agentId, version: agent.version },
 *   environment: environment.environmentId,
 *   initialEvents: [
 *     { type: "user.message", content: [{ type: "text", text: "Write the daily report." }] },
 *   ],
 *   schedule: { expression: "0 9 * * 1-5", timezone: "America/Los_Angeles" },
 *   paused: true,
 * });
 * ```
 *
 * ### Credentials and resources
 * **Example:** A repository, a memory store and a vault
 * ```typescript
 * const deployment = yield* Anthropic.Deployment("Maintainer", {
 *   agent: { id: agent.agentId, version: agent.version },
 *   environment: environment.environmentId,
 *   vaults: [vault.vaultId],
 *   resources: [
 *     { type: "github_repository", url: "https://github.com/acme/api" },
 *     { type: "memory_store", memoryStoreId: store.memoryStoreId, access: "read_write" },
 *   ],
 *   initialEvents: [
 *     { type: "user.message", content: [{ type: "text", text: "Update the dependencies." }] },
 *   ],
 * });
 * ```
 *
 * @resource
 * @product Deployment
 */
export const Deployment = Resource<Deployment>("Anthropic.Deployment");

const toAttributes = (
  deployment: deployments.BetaManagedAgentsDeployment,
): DeploymentAttributes => ({
  deploymentId: deployment.id,
  name: deployment.name,
  agentId: deployment.agent.id,
  agentVersion: deployment.agent.version,
  environmentId: deployment.environment_id,
  status: deployment.status,
  metadata: userMetadata(deployment.metadata),
  createdAt: deployment.created_at,
});

/** A live deployment by id; `undefined` when it is missing or archived. */
const observeDeployment = (deploymentId: string) =>
  deployments
    .getDeployment({ deployment_id: deploymentId, anthropicBeta: MANAGED_AGENTS_BETA })
    .pipe(
      Effect.map((deployment): deployments.BetaManagedAgentsDeployment | undefined =>
        deployment.archived_at === null ? deployment : undefined,
      ),
      Effect.catchTag("NotFound", () => Effect.undefined),
    );

/** The deployment a run that crashed before saving state left behind, if any. */
const findOwnedDeployment = (id: string, instanceId: string) =>
  findOwned(
    id,
    instanceId,
    deployments.listDeployments.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
  );

export const DeploymentProvider = () =>
  Provider.effect(
    Deployment,
    Effect.gen(function* () {
      return {
        stables: ["deploymentId", "createdAt"],
        read: Effect.fn(function* ({ id, instanceId, output }) {
          const deployment =
            output !== undefined
              ? yield* observeDeployment(output.deploymentId)
              : yield* findOwnedDeployment(id, instanceId);
          if (deployment === undefined) return undefined;
          const attrs = toAttributes(deployment);
          const ours =
            output !== undefined ||
            (yield* hasOwnershipMetadata(id, instanceId, deployment.metadata));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const name = yield* physicalName(id, news.name, 256);
          const metadata = { ...news.metadata, ...(yield* ownershipMetadata(id, instanceId)) };
          const configuration = {
            name,
            description: news.description ?? null,
            agent:
              typeof news.agent === "string"
                ? news.agent
                : { type: "agent", id: news.agent.id, version: news.agent.version },
            environment_id: news.environment,
            vault_ids: news.vaults ?? [],
            initial_events: toWire(
              news.initialEvents,
            ) as deployments.CreateDeploymentRequestInitialEventsList,
            resources: toWire(
              news.resources ?? [],
            ) as deployments.CreateDeploymentRequestResourcesList,
            schedule:
              news.schedule === undefined
                ? null
                : {
                    type: "cron",
                    expression: news.schedule.expression,
                    timezone: news.schedule.timezone,
                  },
            budget: (toWire(news.budget) ??
              null) as deployments.BetaManagedAgentsBudgetLimit | null,
          };

          // Observe — the id in state, else a deployment a crashed run stamped.
          const observed =
            output !== undefined
              ? yield* observeDeployment(output.deploymentId)
              : yield* findOwnedDeployment(id, instanceId);

          // Ensure, or sync — the update replaces the whole configuration.
          let deployment: deployments.BetaManagedAgentsDeployment;
          if (observed === undefined) {
            yield* session.note(`Creating deployment ${name}...`);
            deployment = yield* deployments.createDeployment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              ...configuration,
              metadata,
            });
          } else {
            deployment = yield* deployments.updateDeployment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              deployment_id: observed.id,
              ...configuration,
              metadata: metadataPatch(observed.metadata, metadata),
            });
          }

          // Sync — paused or running, against the status the API reports.
          const paused = news.paused ?? false;
          if (paused && deployment.status === "active") {
            deployment = yield* deployments.pauseDeployment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              deployment_id: deployment.id,
            });
          } else if (!paused && deployment.status === "paused") {
            deployment = yield* deployments.unpauseDeployment({
              anthropicBeta: MANAGED_AGENTS_BETA,
              deployment_id: deployment.id,
            });
          }
          return toAttributes(deployment);
        }),
        // The API has no delete for deployments: archiving stops the
        // schedule and is as gone as one gets.
        delete: Effect.fn(function* ({ output }) {
          yield* deployments
            .archiveDeployment({
              deployment_id: output.deploymentId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            deployments.listDeployments.items({ anthropicBeta: MANAGED_AGENTS_BETA }),
          );
          return Array.from(all)
            .filter((deployment) => hasAnyAlchemyMetadata(deployment.metadata))
            .map(toAttributes);
        }),
      };
    }),
  );
