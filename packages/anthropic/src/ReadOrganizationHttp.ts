import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropicAdmin } from "./AnthropicBindings.ts";
import { ReadOrganization, type OrganizationClient } from "./ReadOrganization.ts";

/**
 * HTTP implementation of {@link ReadOrganization}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const organization = yield* Anthropic.ReadOrganization();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadOrganizationHttp))
 * ```
 *
 * @layer
 * @product Organization
 * @provides Anthropic.ReadOrganization
 */
export const ReadOrganizationHttp = Layer.succeed(
  ReadOrganization,
  Effect.fn("Anthropic.ReadOrganization")(function* () {
    const auth = yield* bindAnthropicAdmin;
    const client: OrganizationClient = {
      get: () => auth.authorize(organizations.getCurrentOrganization({})),
      users: (options) => auth.authorizeStream(organizations.listUsers.items(options ?? {})),
      user: (userId) =>
        auth.authorize(organizations.getUser({ user_id: userId })).pipe(
          Effect.map((user): organizations.User | undefined => user),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      workspaces: (options) =>
        auth.authorizeStream(organizations.listWorkspaces.items(options ?? {})),
      workspaceMembers: (workspaceId) =>
        auth.authorizeStream(
          organizations.listWorkspaceMembers.items({ workspace_id: workspaceId }),
        ),
      apiKeys: (options) => auth.authorizeStream(organizations.listApiKeys.items(options ?? {})),
      apiKey: (apiKeyId) =>
        auth.authorize(organizations.getApiKey({ api_key_id: apiKeyId })).pipe(
          Effect.map((key): organizations.ApiKey | undefined => key),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      invites: (options) => auth.authorizeStream(organizations.listInvites.items(options ?? {})),
      rateLimits: (options) =>
        auth.authorizeStream(organizations.getOrganizationRateLimits.items(options ?? {})),
      roles: () => auth.authorizeStream(organizations.listRbacRoles.items({})),
      role: (roleId) =>
        auth.authorize(organizations.getRbacRole({ rbac_role_id: roleId })).pipe(
          Effect.map((role): organizations.RbacRole | undefined => role),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      rolePermissions: (roleId) =>
        auth.authorizeStream(organizations.listRbacRolePermissions.items({ rbac_role_id: roleId })),
      effectiveSpendLimits: (options) =>
        auth.authorizeStream(organizations.listEffectiveSpendLimits.items(options ?? {})),
      validateExternalKey: (externalKeyId) =>
        auth.authorize(organizations.validateExternalKey({ external_key_id: externalKeyId })),
      workspaceRateLimits: (workspaceId) =>
        auth.authorizeStream(
          organizations.getWorkspaceRateLimits.items({
            workspace_id: workspaceId,
            include_inherited: true,
          }),
        ),
    };
    return client;
  }),
);
