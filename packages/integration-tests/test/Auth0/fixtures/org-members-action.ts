import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventUserId, listed, outcome } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/** The organization the member bindings are bound to. */
export const OrgMembersOrganization = Auth0.Organization("OrgMembersOrganization", {
  displayName: "Alchemy organization member bindings",
});

/** The role the scenarios give the member in the organization. */
export const OrgMembersRole = Auth0.Role("OrgMembersRole", {
  description: "Alchemy organization member bindings test",
});

/**
 * An address in TEST-NET-1 (RFC 5737): never a real client, so never
 * blocked. Unblocking it changes nothing on the tenant.
 */
export const UNBLOCKED_IP = "192.0.2.1";

/**
 * The organization member bindings on one Action, with the two anomaly
 * block bindings (they fit under the code limit here). `org-members` adds
 * the user the test created, gives it the role and reads both back;
 * `org-member-removal` takes the role and the membership away again, and
 * checks an IP that was never blocked. The role's ID reaches the handler as
 * a secret.
 */
export default class OrgMembersAction extends Auth0.Action<OrgMembersAction>()(
  "OrgMembersBatchAction",
  Effect.gen(function* () {
    const role = yield* OrgMembersRole;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { ROLE_ID: role.roleId },
    };
  }),
  Effect.gen(function* () {
    const addMembers = yield* Auth0.AddOrganizationMembers(OrgMembersOrganization);
    const listMembers = yield* Auth0.ListOrganizationMembers(OrgMembersOrganization);
    const removeMembers = yield* Auth0.RemoveOrganizationMembers(OrgMembersOrganization);
    const assignRoles = yield* Auth0.AssignOrganizationMemberRoles(OrgMembersOrganization);
    const listRoles = yield* Auth0.ListOrganizationMemberRoles(OrgMembersOrganization);
    const removeRoles = yield* Auth0.RemoveOrganizationMemberRoles(OrgMembersOrganization);
    const listEffectiveRoles =
      yield* Auth0.ListOrganizationMemberEffectiveRoles(OrgMembersOrganization);
    const getBlockedIp = yield* Auth0.GetBlockedIp();
    const unblockIp = yield* Auth0.UnblockIp();

    return {
      onExecuteCredentialsExchange: dispatch({
        // Add the member, give it the role, read both back.
        "org-members": (event) =>
          Effect.gen(function* () {
            const roleId = event.secrets["ROLE_ID"] ?? "";
            const userId = eventUserId("orgmembers", event);
            yield* addMembers({ members: [userId] });
            const members = listed(yield* listMembers({ per_page: 50 }), "user_id");
            yield* assignRoles({ user_id: userId, roles: [roleId] });
            const roles = listed(yield* listRoles({ user_id: userId }), "id");
            const effective = listed(
              yield* listEffectiveRoles({ user_id: userId, take: 10 }),
              "id",
            );
            return {
              member: members.includes(userId),
              roles: roles.includes(roleId),
              effective: effective.includes(roleId),
            };
          }),
        // Give the member the role, then take the role and the membership away.
        "org-member-removal": (event) =>
          Effect.gen(function* () {
            const roleId = event.secrets["ROLE_ID"] ?? "";
            const userId = eventUserId("orgremoval", event);
            yield* addMembers({ members: [userId] });
            yield* assignRoles({ user_id: userId, roles: [roleId] });
            yield* removeRoles({ user_id: userId, roles: [roleId] });
            const rolesAfter = listed(yield* listRoles({ user_id: userId }), "id");
            yield* removeMembers({ members: [userId] });
            const membersAfter = listed(yield* listMembers({ per_page: 50 }), "user_id");
            return {
              roleRemoved: !rolesAfter.includes(roleId),
              memberRemoved: !membersAfter.includes(userId),
              blockedIp: yield* outcome(getBlockedIp({ id: UNBLOCKED_IP })),
              unblockIp: yield* outcome(unblockIp({ id: UNBLOCKED_IP })),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.AddOrganizationMembersHttp,
        Auth0.ListOrganizationMembersHttp,
        Auth0.RemoveOrganizationMembersHttp,
        Auth0.AssignOrganizationMemberRolesHttp,
        Auth0.ListOrganizationMemberRolesHttp,
        Auth0.RemoveOrganizationMemberRolesHttp,
        Auth0.ListOrganizationMemberEffectiveRolesHttp,
        Auth0.GetBlockedIpHttp,
        Auth0.UnblockIpHttp,
      ),
    ),
  ),
) {}
