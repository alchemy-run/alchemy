import * as workspaces from "@distilled.cloud/aws/workspaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createTagsList } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  desiredTagsOf,
  inRegion,
  isOwned,
  policyText,
  regionOf,
  resolveNameConflict,
  retryWhileInUse,
  samePolicy,
  syncTags,
} from "./internal.ts";

/**
 * The settings of an agent-enforced policy (an "Agent Harness policy" in the
 * console). A setting the WorkSpace doesn't know makes it reject the whole
 * policy.
 */
export interface AgentEnforcedPolicyDocument {
  /**
   * What the agent does without asking. `default` asks before changing files
   * or running commands. `acceptEdits` also edits files in its folders
   * without asking. `plan` changes nothing until the user approves a plan.
   * `auto` runs without routine prompts while a classifier blocks actions
   * that don't match the user's request.
   * @default "default"
   */
  permissionMode?: "default" | "acceptEdits" | "plan" | "auto";

  /**
   * Actions that run without asking, such as `PowerShell(npm test)`. Other
   * actions still run once the user approves them.
   */
  allowedTools?: string[];

  /**
   * Actions that are always refused. A tool name on its own, such as
   * `WebFetch`, removes the tool; a pattern, such as
   * `PowerShell(git push *)`, blocks matching actions. Tool names are `Read`,
   * `Edit`, `Write`, `PowerShell`, `WebFetch` and `Skill`. Wins over
   * `allowedTools`.
   */
  disallowedTools?: string[];

  /**
   * Extra folders, as full paths, where the agent's file tools can work. The
   * user's workspace folder (`%USERPROFILE%\workspace`) is always included.
   */
  workingDirectories?: string[];

  /**
   * Whether only the connectors in the persona load. When `false`, users can
   * add MCP servers of their own.
   * @default false
   */
  allowManagedMcpServersOnly?: boolean;
}

export interface AgentEnforcedPolicyProps {
  /**
   * Name of the policy, unique among the agent-enforced policies in the
   * account. If omitted, a unique name is generated. Changing the name
   * replaces the policy.
   */
  name?: string;

  /**
   * The policy the agent applies: its settings, or the JSON text of a policy
   * document for settings these types don't cover yet. Changing it replaces
   * the policy.
   */
  policy: AgentEnforcedPolicyDocument | string;

  /**
   * AWS region to create the policy in. Defaults to the stack's region. Agentic
   * WorkSpaces is not available in every region. Changing the region
   * replaces the policy.
   */
  region?: string;

  /**
   * Tags to apply to the policy. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface AgentEnforcedPolicy extends Resource<
  "AWS.WorkSpaces.AgentEnforcedPolicy",
  AgentEnforcedPolicyProps,
  {
    /** The ID of the agent-enforced policy. */
    policyId: string;
    /** The name of the agent-enforced policy. */
    name: string;
    /** Who owns the policy: `SELF` for a policy you created. */
    owner: workspaces.ResourceOwnerType;
    /** The region the policy lives in. */
    region: string;
  },
  never,
  Providers
> {}

/**
 * An Amazon WorkSpaces agent-enforced policy: a policy that the agent running
 * on an agentic WorkSpace applies to itself.
 *
 * Attach it to WorkSpaces through an `AgenticPersonaConfiguration`. The API
 * has no update operation, so a change to anything but `tags` replaces the
 * policy. For a policy the WorkSpace itself applies, see
 * `WorkspaceEnforcedPolicy`.
 *
 * ### Creating a Policy
 * **Example:** Edit freely, never push
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const policy = yield* WorkSpaces.AgentEnforcedPolicy("OpenDev", {
 *   policy: {
 *     permissionMode: "acceptEdits",
 *     allowedTools: ["PowerShell(git status)", "PowerShell(npm test)"],
 *     disallowedTools: ["PowerShell(git push *)"],
 *     workingDirectories: ["D:\\Projects"],
 *   },
 * });
 * ```
 *
 * **Example:** No commands, no web, managed connectors only
 * ```typescript
 * const policy = yield* WorkSpaces.AgentEnforcedPolicy("LockedDown", {
 *   policy: {
 *     permissionMode: "default",
 *     disallowedTools: ["PowerShell", "WebFetch"],
 *     allowManagedMcpServersOnly: true,
 *   },
 * });
 * ```
 *
 * ### Using a Policy in a Persona
 * **Example:** Enforce the policy on a persona's agents
 * ```typescript
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: ["anthropic.claude-sonnet-5-5"],
 *   agentEnforcedPolicyId: policy.policyId,
 * });
 * ```
 *
 * @resource
 */
export const AgentEnforcedPolicy = Resource<AgentEnforcedPolicy>(
  "AWS.WorkSpaces.AgentEnforcedPolicy",
);

const toAttributes = (
  live: { Id: string; Name: string; Owner: workspaces.ResourceOwnerType },
  region: string,
): AgentEnforcedPolicy["Attributes"] => ({
  policyId: live.Id,
  name: live.Name,
  owner: live.Owner,
  region,
});

/** Read a policy; a `NOT_FOUND` entry becomes `undefined`. */
const readPolicy = (policyId: string) =>
  workspaces
    .batchGetAgentEnforcedPolicy({ PolicyIds: [policyId] })
    .pipe(Effect.map((r) => r.Policies.find((policy) => policy.Id === policyId)));

/** Find one of the account's own policies by its unique name. */
const findPolicyByName = (name: string) =>
  workspaces.listAgentEnforcedPolicies.items({ Owner: "SELF" }).pipe(
    Stream.filter((summary) => summary.Name === name),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.Id : undefined)),
  );

export const AgentEnforcedPolicyProvider = () =>
  Provider.effect(
    AgentEnforcedPolicy,
    Effect.gen(function* () {
      const nameOf = Effect.fn(function* (id: string, props: { name?: string | undefined }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      return AgentEnforcedPolicy.Provider.of({
        stables: ["policyId", "name", "owner", "region"],

        // Policies that Amazon owns are not the account's to manage.
        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listAgentEnforcedPolicies.items({ Owner: "SELF" }).pipe(
            Stream.map((summary) => toAttributes(summary, region)),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          );
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const region = yield* regionOf(output?.region ?? olds?.region);
          return yield* inRegion(region)(
            Effect.gen(function* () {
              const policyId =
                output?.policyId ?? (yield* findPolicyByName(yield* nameOf(id, olds ?? {})));
              if (policyId === undefined) return undefined;
              const live = yield* readPolicy(policyId);
              if (live === undefined) return undefined;
              const attrs = toAttributes(live, region);
              return (yield* isOwned(id, live.Id)) ? attrs : Unowned(attrs);
            }),
          );
        }),

        // Policies are immutable: everything but tags replaces. A policy with
        // an explicit name is deleted first, since names are unique.
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((yield* regionOf(news.region)) !== (yield* regionOf(olds.region))) {
            return { action: "replace" } as const;
          }
          if (news.name !== olds.name || !samePolicy(news.policy, olds.policy)) {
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
              // OBSERVE — the cached ID may point at a policy deleted out of band.
              const live = output?.policyId ? yield* readPolicy(output.policyId) : undefined;

              // ENSURE — a name conflict is a policy we already created (a
              // lost state write or a concurrent create) or someone else's.
              const attrs =
                live !== undefined
                  ? toAttributes(live, region)
                  : yield* workspaces
                      .createAgentEnforcedPolicy({
                        Name: name,
                        PolicyBody: Redacted.make(policyText(news.policy)),
                        Tags: createTagsList(desiredTags),
                      })
                      .pipe(
                        Effect.map((r) => toAttributes(r.PolicySummary, region)),
                        Effect.tap((created) =>
                          session.note(`Created agent-enforced policy ${created.policyId}`),
                        ),
                        Effect.catchTag("ConflictException", (conflict) =>
                          resolveNameConflict(id, "Agent-enforced policy", name, conflict).pipe(
                            Effect.map((policyId) =>
                              toAttributes({ Id: policyId, Name: name, Owner: "SELF" }, region),
                            ),
                          ),
                        ),
                      );

              // SYNC tags against the observed tags.
              yield* syncTags(attrs.policyId, desiredTags);

              return attrs;
            }),
          );
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* retryWhileInUse(
            workspaces.deleteAgentEnforcedPolicy({ PolicyId: output.policyId }),
          ).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            inRegion(output.region),
          );
        }),
      });
    }),
  );
