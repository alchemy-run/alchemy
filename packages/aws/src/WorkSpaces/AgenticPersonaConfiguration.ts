import * as workspaces from "@distilled.cloud/aws/workspaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createTagsList } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  desiredTagsOf,
  inRegion,
  isOwned,
  regionOf,
  resolveNameConflict,
  retryWhileInUse,
  sameIds,
  syncTags,
} from "./internal.ts";

export interface AgenticPersonaConfigurationProps {
  /**
   * Name of the persona configuration, unique among the persona
   * configurations in the account. If omitted, a unique name is generated.
   * Changing the name replaces the persona configuration.
   */
  name?: string;

  /**
   * A description of the persona configuration. Changing it replaces the
   * persona configuration.
   */
  description?: string;

  /**
   * IDs of the models the agent may use, such as
   * `anthropic.claude-sonnet-5-5`. Each must be on the account's model list
   * (see `AccountModel`); an account with no models can't create a persona
   * configuration. Changing the set replaces the persona configuration.
   */
  modelIds: string[];

  /**
   * IDs of the agentic connectors the agent may use, each activated for the
   * account (see `AgenticConnectorActivation`). Changing the set replaces the
   * persona configuration.
   */
  agenticConnectorIds?: string[];

  /**
   * IDs of the agentic contexts written to the WorkSpace for the agent.
   * Changing the set replaces the persona configuration.
   */
  agenticContextIds?: string[];

  /**
   * ID of the WorkSpace-enforced policy the WorkSpace applies. Changing it
   * replaces the persona configuration.
   */
  workspaceEnforcedPolicyId?: string;

  /**
   * ID of the agent-enforced policy the agent applies. Changing it replaces
   * the persona configuration.
   */
  agentEnforcedPolicyId?: string;

  /**
   * AWS region to create the persona configuration in. Defaults to the stack's region. Agentic
   * WorkSpaces is not available in every region. Changing the region
   * replaces the persona configuration.
   */
  region?: string;

  /**
   * Tags to apply to the persona configuration. Merged with internal
   * Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface AgenticPersonaConfiguration extends Resource<
  "AWS.WorkSpaces.AgenticPersonaConfiguration",
  AgenticPersonaConfigurationProps,
  {
    /** The ID of the persona configuration. */
    agenticPersonaConfigurationId: string;
    /** The name of the persona configuration. */
    name: string;
    /** The ID of the agent runtime the persona's WorkSpaces run. */
    agentRuntimeId: string;
    /** The region the persona configuration lives in. */
    region: string;
  },
  never,
  Providers
> {}

/**
 * An Amazon WorkSpaces agentic persona configuration: the models,
 * connectors, contexts and enforced policies that agentic WorkSpaces created
 * with it start from.
 *
 * The API has no update operation, so a change to anything but `tags`
 * replaces the persona configuration. WorkSpaces already created with the
 * old one keep their configuration.
 *
 * ### Creating a Persona
 * **Example:** A persona with one model
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const sonnet = yield* WorkSpaces.AccountModel("Sonnet", {
 *   modelId: "anthropic.claude-sonnet-5-5",
 * });
 *
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   description: "Engineering agents",
 *   modelIds: [sonnet.modelId],
 * });
 * ```
 *
 * **Example:** A persona with the GitHub connector
 * ```typescript
 * const github = yield* WorkSpaces.AgenticConnectorActivation("GitHub", {
 *   agenticConnectorId: "wsacn-github",
 * });
 *
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: [sonnet.modelId],
 *   agenticConnectorIds: [github.agenticConnectorId],
 * });
 * ```
 *
 * ### Contexts and Policies
 * **Example:** A persona with steering and both enforced policies
 * ```typescript
 * const steering = yield* WorkSpaces.AgenticContext("Conventions", {
 *   contextType: "STEERING",
 *   targetFilePath: "conventions.md",
 *   body: "Run the tests before you commit.",
 * });
 * const agentPolicy = yield* WorkSpaces.AgentEnforcedPolicy("AgentGuardrails", {
 *   policy: { permissionMode: "acceptEdits", disallowedTools: ["PowerShell(git push *)"] },
 * });
 * const workspacePolicy = yield* WorkSpaces.WorkspaceEnforcedPolicy("WorkspaceGuardrails", {
 *   policy: { disableInternetAccess: true, deniedPaths: ["~\\.aws", "~\\.ssh"] },
 * });
 *
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: ["anthropic.claude-sonnet-5-5"],
 *   agenticContextIds: [steering.agenticContextId],
 *   agentEnforcedPolicyId: agentPolicy.policyId,
 *   workspaceEnforcedPolicyId: workspacePolicy.policyId,
 * });
 * ```
 *
 * @resource
 */
export const AgenticPersonaConfiguration = Resource<AgenticPersonaConfiguration>(
  "AWS.WorkSpaces.AgenticPersonaConfiguration",
);

const toAttributes = (
  live: workspaces.AgenticPersonaConfiguration,
  region: string,
): AgenticPersonaConfiguration["Attributes"] => ({
  agenticPersonaConfigurationId: live.Id,
  name: live.Name,
  agentRuntimeId: live.AgentRuntimeId,
  region,
});

/** Read a persona configuration; a `NOT_FOUND` entry becomes `undefined`. */
const readPersona = (agenticPersonaConfigurationId: string) =>
  workspaces
    .batchGetAgenticPersonaConfiguration({
      AgenticPersonaConfigurationIds: [agenticPersonaConfigurationId],
    })
    .pipe(
      Effect.map((r) =>
        r.AgenticPersonaConfigurations.find(
          (persona) => persona.Id === agenticPersonaConfigurationId,
        ),
      ),
    );

/** Find a persona configuration by its account-unique name. */
const findPersonaByName = (name: string) =>
  workspaces.listAgenticPersonaConfigurations.items({}).pipe(
    Stream.filter((summary) => summary.Name === name),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.Id : undefined)),
  );

export const AgenticPersonaConfigurationProvider = () =>
  Provider.effect(
    AgenticPersonaConfiguration,
    Effect.gen(function* () {
      const nameOf = Effect.fn(function* (id: string, props: { name?: string | undefined }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      return AgenticPersonaConfiguration.Provider.of({
        stables: ["agenticPersonaConfigurationId", "name", "agentRuntimeId", "region"],

        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listAgenticPersonaConfigurations.items({}).pipe(
            Stream.mapEffect((summary) => readPersona(summary.Id), { concurrency: 5 }),
            Stream.filter((live) => live !== undefined),
            Stream.map((live) => toAttributes(live, region)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          );
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const region = yield* regionOf(output?.region ?? olds?.region);
          return yield* inRegion(region)(
            Effect.gen(function* () {
              const personaId =
                output?.agenticPersonaConfigurationId ??
                (yield* findPersonaByName(yield* nameOf(id, olds ?? {})));
              if (personaId === undefined) return undefined;
              const live = yield* readPersona(personaId);
              if (live === undefined) return undefined;
              const attrs = toAttributes(live, region);
              return (yield* isOwned(id, live.Id)) ? attrs : Unowned(attrs);
            }),
          );
        }),

        // Persona configurations are immutable: everything but tags replaces.
        // One with an explicit name is deleted first, since names are unique.
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((yield* regionOf(news.region)) !== (yield* regionOf(olds.region))) {
            return { action: "replace" } as const;
          }
          if (
            news.name !== olds.name ||
            news.description !== olds.description ||
            !sameIds(news.modelIds, olds.modelIds) ||
            !sameIds(news.agenticConnectorIds, olds.agenticConnectorIds) ||
            !sameIds(news.agenticContextIds, olds.agenticContextIds) ||
            news.workspaceEnforcedPolicyId !== olds.workspaceEnforcedPolicyId ||
            news.agentEnforcedPolicyId !== olds.agentEnforcedPolicyId
          ) {
            return news.name !== undefined && news.name === olds.name
              ? ({ action: "replace", deleteFirst: true } as const)
              : ({ action: "replace" } as const);
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* nameOf(id, news));
          const desiredTags = yield* desiredTagsOf(id, news.tags);
          const region = yield* regionOf(output?.region ?? news.region);

          return yield* inRegion(region)(
            Effect.gen(function* () {
              // OBSERVE — the cached ID may point at a persona deleted out of band.
              let live = output?.agenticPersonaConfigurationId
                ? yield* readPersona(output.agenticPersonaConfigurationId)
                : undefined;

              // ENSURE — a name conflict is a persona we already created (a
              // lost state write or a concurrent create) or someone else's.
              if (live === undefined) {
                const personaId = yield* workspaces
                  .createAgenticPersonaConfiguration({
                    Name: name,
                    Description: news.description,
                    ModelIds: news.modelIds,
                    AgenticConnectorIds: news.agenticConnectorIds,
                    AgenticContextIds: news.agenticContextIds,
                    WorkspaceEnforcedPolicyId: news.workspaceEnforcedPolicyId,
                    AgentEnforcedPolicyId: news.agentEnforcedPolicyId,
                    Tags: createTagsList(desiredTags),
                  })
                  .pipe(
                    Effect.map((r) => r.AgenticPersonaConfigurationId),
                    Effect.catchTag("ConflictException", (conflict) =>
                      resolveNameConflict(id, "Agentic persona configuration", name, conflict),
                    ),
                  );
                yield* session.note(`Created agentic persona configuration ${personaId}`);
                live = yield* readPersona(personaId);
                if (live === undefined) {
                  return yield* new workspaces.ResourceNotFoundException({
                    message: `Agentic persona configuration ${personaId} was not found after it was created.`,
                  });
                }
              }

              // SYNC tags against the observed tags.
              yield* syncTags(live.Id, desiredTags);

              return toAttributes(live, region);
            }),
          );
        }),

        // A conflict means another request is already deleting it.
        delete: Effect.fn(function* ({ output }) {
          yield* retryWhileInUse(
            workspaces.deleteAgenticPersonaConfiguration({
              AgenticPersonaConfigurationId: output.agenticPersonaConfigurationId,
            }),
          ).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            inRegion(output.region),
          );
        }),
      });
    }),
  );
