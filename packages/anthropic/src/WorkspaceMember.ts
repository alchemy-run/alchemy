import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** What a member may do in a workspace. */
export type WorkspaceRole =
  | "workspace_user"
  | "workspace_developer"
  | "workspace_restricted_developer"
  | "workspace_admin"
  | "workspace_billing";

export interface WorkspaceMemberProps {
  /** The workspace's id (`wrkspc_…`). Changing it replaces the membership. */
  workspace: string;
  /**
   * The id (`user_…`) of a member of the organization. Changing it replaces
   * the membership.
   */
  user: string;
  /**
   * What the user may do in the workspace. `workspace_billing` cannot be
   * given when the membership is created, only on a later update: the
   * membership is created as `workspace_user` and then raised.
   */
  role: WorkspaceRole;
}

export interface WorkspaceMemberAttributes {
  /** The workspace's id. */
  workspaceId: string;
  /** The user's id. */
  userId: string;
  /** What the user may do in the workspace. */
  role: string;
}

export interface WorkspaceMember extends Resource<
  "Anthropic.WorkspaceMember",
  WorkspaceMemberProps,
  WorkspaceMemberAttributes,
  never,
  Providers
> {}

/**
 * A user's membership of a {@link Workspace}, with the role they hold
 * there. The user must already belong to the organization: invite them with
 * {@link Invite} first.
 *
 * Organization admins reach every workspace without a membership, and
 * cannot be given one.
 *
 * Managing members takes the organization's Admin API key (`adminApiKey`
 * in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/api/admin-api/workspace_members/create-workspace-member
 *
 * ### Adding a member
 * **Example:** A developer in the staging workspace
 * ```typescript
 * const staging = yield* Anthropic.Workspace("Staging", {});
 * yield* Anthropic.WorkspaceMember("Alice", {
 *   workspace: staging.workspaceId,
 *   user: "user_01WCz1FkmYMm4gnmykNKUu3Q",
 *   role: "workspace_developer",
 * });
 * ```
 *
 * ### Changing a role
 * **Example:** Raise a member to workspace admin
 * ```typescript
 * yield* Anthropic.WorkspaceMember("Alice", {
 *   workspace: staging.workspaceId,
 *   user: "user_01WCz1FkmYMm4gnmykNKUu3Q",
 *   role: "workspace_admin",
 * });
 * ```
 *
 * @resource
 * @product Workspace
 */
export const WorkspaceMember = Resource<WorkspaceMember>("Anthropic.WorkspaceMember");

const toAttributes = (member: organizations.WorkspaceMemberSchema): WorkspaceMemberAttributes => ({
  workspaceId: member.workspace_id,
  userId: member.user_id,
  role: member.workspace_role,
});

const observeMember = (workspaceId: string, userId: string) =>
  organizations.getWorkspaceMember({ workspace_id: workspaceId, user_id: userId }).pipe(
    Effect.map((member): organizations.WorkspaceMemberSchema | undefined => member),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

export const WorkspaceMemberProvider = () =>
  Provider.effect(
    WorkspaceMember,
    Effect.gen(function* () {
      return {
        stables: ["workspaceId", "userId"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.workspace !== output.workspaceId || news.user !== output.userId) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const workspaceId = output?.workspaceId ?? olds?.workspace;
          const userId = output?.userId ?? olds?.user;
          if (workspaceId === undefined || userId === undefined) return undefined;
          const member = yield* observeMember(workspaceId, userId);
          if (member === undefined) return undefined;
          // A membership this stack has no record of adding is somebody else's.
          return output !== undefined ? toAttributes(member) : Unowned(toAttributes(member));
        }),
        reconcile: Effect.fn(function* ({ news, session }) {
          // Observe
          let member = yield* observeMember(news.workspace, news.user);

          // Ensure — `workspace_billing` is not accepted on create.
          if (member === undefined) {
            yield* session.note(`Adding ${news.user} to workspace ${news.workspace}...`);
            member = yield* organizations
              .createWorkspaceMember({
                workspace_id: news.workspace,
                user_id: news.user,
                workspace_role: news.role === "workspace_billing" ? "workspace_user" : news.role,
              })
              .pipe(asAdmin);
          }

          // Sync — the role, against what the API reports.
          if (member.workspace_role !== news.role) {
            member = yield* organizations
              .updateWorkspaceMember({
                workspace_id: news.workspace,
                user_id: news.user,
                workspace_role: news.role,
              })
              .pipe(asAdmin);
          }
          return toAttributes(member);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations
            .deleteWorkspaceMember({ workspace_id: output.workspaceId, user_id: output.userId })
            .pipe(
              // Already removed, or the workspace itself is gone.
              Effect.catchTag(["WorkspaceMemberNotFound", "NotFound"], () => Effect.void),
              asAdmin,
            );
        }),
        // A membership carries no marker of who made it, so nothing is
        // listed: nuke reaches memberships through their workspace.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): WorkspaceMemberAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
