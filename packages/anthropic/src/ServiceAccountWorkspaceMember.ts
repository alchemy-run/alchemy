import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";
import type { WorkspaceRole } from "./WorkspaceMember.ts";

export interface ServiceAccountWorkspaceMemberProps {
  /** The workspace's id (`wrkspc_…`). Changing it replaces the membership. */
  workspace: string;
  /** The service account's id (`svac_…`). Changing it replaces the membership. */
  serviceAccount: string;
  /** What the service account may do in the workspace. */
  role: Exclude<WorkspaceRole, "workspace_billing">;
}

export interface ServiceAccountWorkspaceMemberAttributes {
  /** The workspace's id. */
  workspaceId: string;
  /** The service account's id. */
  serviceAccountId: string;
  /** What the service account may do in the workspace. */
  role: string;
}

export interface ServiceAccountWorkspaceMember extends Resource<
  "Anthropic.ServiceAccountWorkspaceMember",
  ServiceAccountWorkspaceMemberProps,
  ServiceAccountWorkspaceMemberAttributes,
  never,
  Providers
> {}

/**
 * A {@link ServiceAccount}'s membership of a {@link Workspace}, with the
 * role it holds there. A `developer` service account can only be issued
 * tokens for the workspaces it is a member of.
 *
 * Managing it takes an OAuth access token with the `org:admin` scope
 * (`authToken` in the Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`).
 * @see https://platform.claude.com/docs/en/manage-claude/workload-identity-federation
 *
 * ### Adding a service account to a workspace
 * **Example:** The deploy pipeline, as a developer in production
 * ```typescript
 * const deployer = yield* Anthropic.ServiceAccount("Deployer", {});
 * yield* Anthropic.ServiceAccountWorkspaceMember("DeployerInProduction", {
 *   workspace: production.workspaceId,
 *   serviceAccount: deployer.serviceAccountId,
 *   role: "workspace_developer",
 * });
 * ```
 *
 * @resource
 * @product Workload Identity
 */
export const ServiceAccountWorkspaceMember = Resource<ServiceAccountWorkspaceMember>(
  "Anthropic.ServiceAccountWorkspaceMember",
);

const toAttributes = (
  member: organizations.ServiceAccountWorkspaceMember,
): ServiceAccountWorkspaceMemberAttributes => ({
  workspaceId: member.workspace_id,
  serviceAccountId: member.service_account_id,
  role: member.workspace_role,
});

const observeMember = (workspaceId: string, serviceAccountId: string) =>
  organizations
    .getServiceAccountWorkspaceMember({
      workspace_id: workspaceId,
      service_account_id: serviceAccountId,
    })
    .pipe(
      Effect.map((member): organizations.ServiceAccountWorkspaceMember | undefined => member),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asOAuth,
    );

export const ServiceAccountWorkspaceMemberProvider = () =>
  Provider.effect(
    ServiceAccountWorkspaceMember,
    Effect.gen(function* () {
      return {
        stables: ["workspaceId", "serviceAccountId"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (
            news.workspace !== output.workspaceId ||
            news.serviceAccount !== output.serviceAccountId
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const workspaceId = output?.workspaceId ?? olds?.workspace;
          const serviceAccountId = output?.serviceAccountId ?? olds?.serviceAccount;
          if (workspaceId === undefined || serviceAccountId === undefined) return undefined;
          const member = yield* observeMember(workspaceId, serviceAccountId);
          if (member === undefined) return undefined;
          // A membership this stack has no record of adding is somebody else's.
          return output !== undefined ? toAttributes(member) : Unowned(toAttributes(member));
        }),
        reconcile: Effect.fn(function* ({ news, session }) {
          // Observe
          let member = yield* observeMember(news.workspace, news.serviceAccount);

          // Ensure
          if (member === undefined) {
            yield* session.note(`Adding ${news.serviceAccount} to workspace ${news.workspace}...`);
            member = yield* organizations
              .createServiceAccountWorkspaceMember({
                workspace_id: news.workspace,
                service_account_id: news.serviceAccount,
                workspace_role: news.role,
              })
              .pipe(asOAuth);
          }

          // Sync — the role, against what the API reports.
          if (member.workspace_role !== news.role) {
            member = yield* organizations
              .updateServiceAccountWorkspaceMember({
                workspace_id: news.workspace,
                service_account_id: news.serviceAccount,
                workspace_role: news.role,
              })
              .pipe(asOAuth);
          }
          return toAttributes(member);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteServiceAccountWorkspaceMember({
              workspace_id: output.workspaceId,
              service_account_id: output.serviceAccountId,
            })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        // A membership carries no marker of who made it, so nothing is
        // listed: archiving a service account takes its memberships with it.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): ServiceAccountWorkspaceMemberAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
