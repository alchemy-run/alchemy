import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropicAdmin, bindOwnerTags } from "./AnthropicBindings.ts";
import { CreateWorkspace, type WorkspacesClient } from "./CreateWorkspace.ts";

/**
 * HTTP implementation of {@link CreateWorkspace}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const workspaces = yield* Anthropic.CreateWorkspace();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateWorkspaceHttp))
 * ```
 *
 * @layer
 * @product Workspace
 * @provides Anthropic.CreateWorkspace
 */
export const CreateWorkspaceHttp = Layer.succeed(
  CreateWorkspace,
  Effect.fn("Anthropic.CreateWorkspace")(function* () {
    const auth = yield* bindAnthropicAdmin;
    const owner = yield* bindOwnerTags;
    const client: WorkspacesClient = {
      create: Effect.fn("Anthropic.CreateWorkspace.create")(function* (options) {
        return yield* auth.authorize(
          organizations.createWorkspace({
            ...options,
            tags: { ...options.tags, ...(yield* owner) },
          }),
        );
      }),
      get: (workspaceId) =>
        auth.authorize(organizations.getWorkspace({ workspace_id: workspaceId })).pipe(
          Effect.map((workspace): organizations.Workspace | undefined => workspace),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      list: () =>
        Stream.unwrap(
          Effect.map(owner, (tags) => {
            const owned = Object.entries(tags);
            return auth
              .authorizeStream(organizations.listWorkspaces.items({ include_default: false }))
              .pipe(
                Stream.filter(
                  (workspace) =>
                    workspace.archived_at === null &&
                    owned.length > 0 &&
                    owned.every(([key, value]) => workspace.tags[key] === value),
                ),
              );
          }),
        ),
      update: (workspaceId, options) =>
        auth.authorize(organizations.updateWorkspace({ ...options, workspace_id: workspaceId })),
      archive: (workspaceId) =>
        auth.authorize(organizations.archiveWorkspace({ workspace_id: workspaceId })),
      addMember: (workspaceId, userId, role) =>
        auth.authorize(
          organizations.createWorkspaceMember({
            workspace_id: workspaceId,
            user_id: userId,
            workspace_role: role,
          }),
        ),
      setMemberRole: (workspaceId, userId, role) =>
        auth.authorize(
          organizations.updateWorkspaceMember({
            workspace_id: workspaceId,
            user_id: userId,
            workspace_role: role,
          }),
        ),
      removeMember: (workspaceId, userId) =>
        auth
          .authorize(
            organizations.deleteWorkspaceMember({ workspace_id: workspaceId, user_id: userId }),
          )
          .pipe(
            Effect.asVoid,
            Effect.catchTag(["WorkspaceMemberNotFound", "NotFound"], () => Effect.void),
          ),
    };
    return client;
  }),
);
