import type * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { WorkspaceRole } from "./WorkspaceMember.ts";

/** What to create a workspace with. */
export interface CreateWorkspaceOptions {
  /** The workspace's name, 1-40 characters, unique among active workspaces. */
  name: string;
  /** The colour the Console shows the workspace in, as a hex code. */
  display_color?: string;
  /** Your own tags. The host's `alchemy::*` tags are added on top. */
  tags?: Record<string, string>;
  /** Where the workspace's data lives and where its requests may run. */
  data_residency?: organizations.DataResidencyCreateParams;
}

/** What to change on a workspace. A field left out is unchanged. */
export type UpdateWorkspaceOptions = Pick<
  organizations.UpdateWorkspaceRequest,
  "name" | "display_color" | "tags" | "data_residency"
>;

/** Create a workspace per tenant, and manage it and its members. */
export interface WorkspacesClient {
  /** Creates a workspace. */
  create(
    options: CreateWorkspaceOptions,
  ): Effect.Effect<organizations.Workspace, organizations.CreateWorkspaceError, RuntimeContext>;
  /** The workspace with this id (`wrkspc_…`), or `undefined`. */
  get(
    workspaceId: string,
  ): Effect.Effect<
    organizations.Workspace | undefined,
    organizations.GetWorkspaceError,
    RuntimeContext
  >;
  /** The active workspaces this host created. */
  list(): Stream.Stream<organizations.Workspace, organizations.ListWorkspacesError, RuntimeContext>;
  /** Renames a workspace, or changes its colour, tags or inference geos. */
  update(
    workspaceId: string,
    options: UpdateWorkspaceOptions,
  ): Effect.Effect<organizations.Workspace, organizations.UpdateWorkspaceError, RuntimeContext>;
  /**
   * Archives a workspace: its API keys stop working at once. It cannot be
   * restored, and the API has no delete.
   */
  archive(
    workspaceId: string,
  ): Effect.Effect<organizations.Workspace, organizations.ArchiveWorkspaceError, RuntimeContext>;
  /** Adds a member of the organization to a workspace. */
  addMember(
    workspaceId: string,
    userId: string,
    role: Exclude<WorkspaceRole, "workspace_billing">,
  ): Effect.Effect<
    organizations.WorkspaceMemberSchema,
    organizations.CreateWorkspaceMemberError,
    RuntimeContext
  >;
  /** Changes what a member may do in a workspace. */
  setMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Effect.Effect<
    organizations.WorkspaceMemberSchema,
    organizations.UpdateWorkspaceMemberError,
    RuntimeContext
  >;
  /** Removes a member from a workspace. Removing one who is gone succeeds. */
  removeMember(
    workspaceId: string,
    userId: string,
  ): Effect.Effect<void, organizations.DeleteWorkspaceMemberError, RuntimeContext>;
}

/**
 * Create workspaces from your own code: one per customer or per team, so
 * each has its own usage, rate limits and members.
 *
 * For the workspaces you know at deploy time, declare a {@link Workspace}
 * instead.
 *
 * Workspaces created at run time are tagged with the stack, stage and host
 * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`) and are not archived
 * when the stack is destroyed. `list()` returns the ones this host created.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. An admin key can change every workspace and member of the
 * organization, and the API has no narrower one: bind this only into a host
 * you trust with that.
 * :::
 *
 * ### Creating a workspace per customer
 * **Example:** A workspace when a customer signs up
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const workspaces = yield* Anthropic.CreateWorkspace();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const customer = (yield* request.json) as { id: string; slug: string };
 *         const workspace = yield* workspaces.create({
 *           name: customer.slug,
 *           tags: { customer_id: customer.id },
 *         });
 *         return yield* HttpServerResponse.json({ workspaceId: workspace.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateWorkspaceHttp)),
 * ) {}
 * ```
 *
 * ### Managing members
 * **Example:** Give a member access to the workspace
 * ```typescript
 * yield* workspaces.addMember(workspace.id, userId, "workspace_developer");
 * ```
 *
 * @binding
 * @product Workspace
 */
export interface CreateWorkspace extends Binding.Service<
  CreateWorkspace,
  "Anthropic.CreateWorkspace",
  () => Effect.Effect<WorkspacesClient>
> {}

export const CreateWorkspace = Binding.Service<CreateWorkspace>("Anthropic.CreateWorkspace");
