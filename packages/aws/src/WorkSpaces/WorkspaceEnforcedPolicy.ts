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
 * The settings of a WorkSpace-enforced policy (an "OS policy" in the
 * console). Paths are full (`D:\repos`) or start with `~` or
 * `%USERPROFILE%` to apply in every user profile. A setting or path the
 * WorkSpace doesn't accept makes it reject the whole policy.
 */
export interface WorkspaceEnforcedPolicyDocument {
  /**
   * Whether the agent, and programs it starts, are kept off the internet.
   * Model requests and connectors keep working either way. The agent reaches
   * the internet only when this is `false`.
   * @default true
   */
  disableInternetAccess?: boolean;

  /**
   * Folders the agent can read and change, including the user's existing
   * files. The agent's working folder is always writable.
   */
  writablePaths?: string[];

  /**
   * Folders the agent can read but not change, on top of the built-in set
   * (Documents, Desktop, Downloads and common code folders).
   */
  readablePaths?: string[];

  /**
   * Folders the agent, and programs it starts, can neither read nor write.
   * Wins over `writablePaths` and `readablePaths`.
   */
  deniedPaths?: string[];
}

export interface WorkspaceEnforcedPolicyProps {
  /**
   * Name of the policy, unique among the WorkSpace-enforced policies in the
   * account. If omitted, a unique name is generated. Changing the name
   * replaces the policy.
   */
  name?: string;

  /**
   * The policy Windows applies on the WorkSpace: its settings, or the JSON
   * text of a policy document for settings these types don't cover yet.
   * Changing it replaces the policy.
   */
  policy: WorkspaceEnforcedPolicyDocument | string;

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

export interface WorkspaceEnforcedPolicy extends Resource<
  "AWS.WorkSpaces.WorkspaceEnforcedPolicy",
  WorkspaceEnforcedPolicyProps,
  {
    /** The ID of the WorkSpace-enforced policy. */
    policyId: string;
    /** The name of the WorkSpace-enforced policy. */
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
 * An Amazon WorkSpaces WorkSpace-enforced policy: a policy that an agentic
 * WorkSpace applies, outside the agent's control.
 *
 * Attach it to WorkSpaces through an `AgenticPersonaConfiguration`. The API
 * has no update operation, so a change to anything but `tags` replaces the
 * policy. For a policy the agent applies to itself, see
 * `AgentEnforcedPolicy`.
 *
 * ### Creating a Policy
 * **Example:** Let the agent reach the internet
 * ```typescript
 * import * as WorkSpaces from "@alchemy.run/aws/WorkSpaces";
 *
 * const policy = yield* WorkSpaces.WorkspaceEnforcedPolicy("OpenDev", {
 *   policy: { disableInternetAccess: false },
 * });
 * ```
 *
 * **Example:** No internet, credentials and browser profiles out of reach
 * ```typescript
 * const policy = yield* WorkSpaces.WorkspaceEnforcedPolicy("LockedDown", {
 *   policy: {
 *     disableInternetAccess: true,
 *     writablePaths: ["D:\\Projects\\Billing"],
 *     deniedPaths: ["~\\.aws", "~\\.ssh", "~\\AppData\\Local\\Google\\Chrome\\User Data"],
 *   },
 * });
 * ```
 *
 * ### Using a Policy in a Persona
 * **Example:** Enforce the policy on a persona's WorkSpaces
 * ```typescript
 * const persona = yield* WorkSpaces.AgenticPersonaConfiguration("Engineer", {
 *   modelIds: ["anthropic.claude-sonnet-5-5"],
 *   workspaceEnforcedPolicyId: policy.policyId,
 * });
 * ```
 *
 * @resource
 */
export const WorkspaceEnforcedPolicy = Resource<WorkspaceEnforcedPolicy>(
  "AWS.WorkSpaces.WorkspaceEnforcedPolicy",
);

const toAttributes = (
  live: { Id: string; Name: string; Owner: workspaces.ResourceOwnerType },
  region: string,
): WorkspaceEnforcedPolicy["Attributes"] => ({
  policyId: live.Id,
  name: live.Name,
  owner: live.Owner,
  region,
});

/** Read a policy; a `NOT_FOUND` entry becomes `undefined`. */
const readPolicy = (policyId: string) =>
  workspaces
    .batchGetWorkspaceEnforcedPolicy({ PolicyIds: [policyId] })
    .pipe(Effect.map((r) => r.Policies.find((policy) => policy.Id === policyId)));

/** Find one of the account's own policies by its unique name. */
const findPolicyByName = (name: string) =>
  workspaces.listWorkspaceEnforcedPolicies.items({ Owner: "SELF" }).pipe(
    Stream.filter((summary) => summary.Name === name),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.Id : undefined)),
  );

export const WorkspaceEnforcedPolicyProvider = () =>
  Provider.effect(
    WorkspaceEnforcedPolicy,
    Effect.gen(function* () {
      const nameOf = Effect.fn(function* (id: string, props: { name?: string | undefined }) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      return WorkspaceEnforcedPolicy.Provider.of({
        stables: ["policyId", "name", "owner", "region"],

        // Policies that Amazon owns are not the account's to manage.
        list: Effect.fn(function* () {
          const region = yield* regionOf(undefined);
          return yield* workspaces.listWorkspaceEnforcedPolicies.items({ Owner: "SELF" }).pipe(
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
                      .createWorkspaceEnforcedPolicy({
                        Name: name,
                        PolicyBody: Redacted.make(policyText(news.policy)),
                        Tags: createTagsList(desiredTags),
                      })
                      .pipe(
                        Effect.map((r) => toAttributes(r.PolicySummary, region)),
                        Effect.tap((created) =>
                          session.note(`Created WorkSpace-enforced policy ${created.policyId}`),
                        ),
                        Effect.catchTag("ConflictException", (conflict) =>
                          resolveNameConflict(id, "WorkSpace-enforced policy", name, conflict).pipe(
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
            workspaces.deleteWorkspaceEnforcedPolicy({ PolicyId: output.policyId }),
          ).pipe(
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
            inRegion(output.region),
          );
        }),
      });
    }),
  );
