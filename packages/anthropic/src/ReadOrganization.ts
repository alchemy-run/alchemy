import type * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** The organization the Admin API key belongs to. */
export type OrganizationInfo = organizations.OrganizationSchema;
/** A member of the organization. */
export type OrganizationUser = organizations.User;
/** A workspace as the Admin API reports it. */
export type WorkspaceInfo = organizations.Workspace;
/** An API key as the Admin API reports it: never the key itself. */
export type ApiKeyInfo = organizations.ApiKey;
/** One of the organization's rate limits. */
export type OrganizationRateLimit = organizations.RateLimit;
/** An invitation to join the organization. */
export type InviteInfo = organizations.InviteSchema;

/** Read the organization: who is in it, its workspaces, keys and limits. */
export interface OrganizationClient {
  /** The organization's id and name. */
  get(): Effect.Effect<OrganizationInfo, organizations.GetCurrentOrganizationError, RuntimeContext>;
  /** The organization's members, read page by page as the stream is pulled. */
  users(
    options?: Pick<organizations.ListUsersRequest, "email" | "roles__">,
  ): Stream.Stream<OrganizationUser, organizations.ListUsersError, RuntimeContext>;
  /** The member with this id (`user_…`), or `undefined`. */
  user(
    userId: string,
  ): Effect.Effect<OrganizationUser | undefined, organizations.GetUserError, RuntimeContext>;
  /** The organization's workspaces; archived ones only when asked. */
  workspaces(
    options?: Pick<organizations.ListWorkspacesRequest, "include_archived" | "include_default">,
  ): Stream.Stream<WorkspaceInfo, organizations.ListWorkspacesError, RuntimeContext>;
  /** The members of one workspace. */
  workspaceMembers(
    workspaceId: string,
  ): Stream.Stream<
    organizations.WorkspaceMemberSchema,
    organizations.ListWorkspaceMembersError,
    RuntimeContext
  >;
  /** The organization's API keys, without their secrets. */
  apiKeys(
    options?: Pick<
      organizations.ListApiKeysRequest,
      "status" | "workspace_id" | "created_by_user_id"
    >,
  ): Stream.Stream<ApiKeyInfo, organizations.ListApiKeysError, RuntimeContext>;
  /** The API key with this id (`apikey_…`), or `undefined`. */
  apiKey(
    apiKeyId: string,
  ): Effect.Effect<ApiKeyInfo | undefined, organizations.GetApiKeyError, RuntimeContext>;
  /** The invitations sent, pending and past. */
  invites(
    options?: Pick<organizations.ListInvitesRequest, "email" | "statuses__" | "roles__">,
  ): Stream.Stream<InviteInfo, organizations.ListInvitesError, RuntimeContext>;
  /** The organization's rate limits: all of them, or those for one model or group. */
  rateLimits(
    options?: Pick<organizations.GetOrganizationRateLimitsRequest, "model" | "group_type">,
  ): Stream.Stream<
    OrganizationRateLimit,
    organizations.GetOrganizationRateLimitsError,
    RuntimeContext
  >;
  /**
   * The roles a group or a member can hold, built-in and custom. Refused
   * with `MissingScopes` to a key without the `read:rbac_roles` scope.
   */
  roles(): Stream.Stream<organizations.RbacRole, organizations.ListRbacRolesError, RuntimeContext>;
  /** The role with this id, or `undefined`. */
  role(
    roleId: string,
  ): Effect.Effect<
    organizations.RbacRole | undefined,
    organizations.GetRbacRoleError,
    RuntimeContext
  >;
  /** What one role allows. */
  rolePermissions(
    roleId: string,
  ): Stream.Stream<
    organizations.RbacRolePermission,
    organizations.ListRbacRolePermissionsError,
    RuntimeContext
  >;
  /**
   * What each member may spend and has spent this period, after the
   * organization's, a group's and their own limit are combined.
   */
  effectiveSpendLimits(
    options?: Pick<organizations.ListEffectiveSpendLimitsRequest, "user_ids__" | "period__">,
  ): Stream.Stream<
    organizations.SpendSummary,
    organizations.ListEffectiveSpendLimitsError,
    RuntimeContext
  >;
  /**
   * Asks Anthropic to use an external key now, and reports whether your
   * key management service let it.
   */
  validateExternalKey(
    externalKeyId: string,
  ): Effect.Effect<
    organizations.ValidateExternalKeyResponse,
    organizations.ValidateExternalKeyError,
    RuntimeContext
  >;
  /** One workspace's rate limits, the organization's own where it sets none. */
  workspaceRateLimits(
    workspaceId: string,
  ): Stream.Stream<
    organizations.WorkspaceRateLimit,
    organizations.GetWorkspaceRateLimitsError,
    RuntimeContext
  >;
}

/**
 * Read your organization from your own code: an admin page that lists
 * members and workspaces, or a check that finds API keys nobody has rotated.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. An admin key can change every workspace and member of the
 * organization, and the API has no read-only one: bind this only into a
 * host you trust with that.
 * :::
 *
 * ### Reading the organization
 * **Example:** List the members of every workspace
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const organization = yield* Anthropic.ReadOrganization();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const workspaces = yield* organization.workspaces().pipe(Stream.runCollect);
 *         for (const workspace of workspaces) {
 *           const members = yield* organization.workspaceMembers(workspace.id).pipe(Stream.runCollect);
 *         }
 *         return yield* HttpServerResponse.json({ workspaces: workspaces.length });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadOrganizationHttp)),
 * ) {}
 * ```
 *
 * **Example:** Find active API keys
 * ```typescript
 * const active = yield* organization.apiKeys({ status: "active" }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Organization
 */
export interface ReadOrganization extends Binding.Service<
  ReadOrganization,
  "Anthropic.ReadOrganization",
  () => Effect.Effect<OrganizationClient>
> {}

export const ReadOrganization = Binding.Service<ReadOrganization>("Anthropic.ReadOrganization");
