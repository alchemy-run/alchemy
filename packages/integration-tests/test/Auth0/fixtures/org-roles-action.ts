import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventUserId, isList, listed, MISSING_GROUP_ID, outcome } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/** The organization the role read bindings are bound to. */
export const OrgRolesOrganization = Auth0.Organization("OrgRolesOrganization", {
  displayName: "Alchemy organization role bindings",
});

/** The role the test gives the member in the organization (out of band). */
export const OrgRolesRole = Auth0.Role("OrgRolesRole", {
  description: "Alchemy organization role bindings test",
});

/**
 * The organization role and group read bindings on one Action. The test
 * makes the scenario's user a member with the role before the scenario
 * runs; `org-role-reads` reads where the member's role comes from, who
 * holds the role and which groups do (none: groups come only from
 * directory sync), and a group that does not exist. The role's ID reaches
 * the handler as a secret.
 */
export default class OrgRolesAction extends Auth0.Action<OrgRolesAction>()(
  "OrgRolesBatchAction",
  Effect.gen(function* () {
    const role = yield* OrgRolesRole;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { ROLE_ID: role.roleId },
    };
  }),
  Effect.gen(function* () {
    const listRoleSourceGroups =
      yield* Auth0.ListOrganizationMemberRoleSourceGroups(OrgRolesOrganization);
    const listRoleMembers = yield* Auth0.ListOrganizationRoleMembers(OrgRolesOrganization);
    const listRoleGroups = yield* Auth0.ListOrganizationRoleGroups(OrgRolesOrganization);
    const listGroups = yield* Auth0.ListOrganizationGroups(OrgRolesOrganization);
    const listGroupRoles = yield* Auth0.ListOrganizationGroupRoles(OrgRolesOrganization);

    return {
      onExecuteCredentialsExchange: dispatch({
        "org-role-reads": (event) =>
          Effect.gen(function* () {
            const roleId = event.secrets["ROLE_ID"] ?? "";
            const userId = eventUserId("orgroles", event);
            const sourceGroups = yield* listRoleSourceGroups({
              user_id: userId,
              role_id: roleId,
              take: 10,
            });
            const roleMembers = listed(
              yield* listRoleMembers({ role_id: roleId, take: 10 }),
              "user_id",
            );
            const roleGroups = yield* listRoleGroups({ role_id: roleId, take: 10 });
            const groups = yield* listGroups({ take: 10 });
            return {
              sourceGroups: isList(sourceGroups) ? listed(sourceGroups, "id").length : "not a list",
              roleMember: roleMembers.includes(userId),
              roleGroups: isList(roleGroups) ? listed(roleGroups, "id").length : "not a list",
              groups: isList(groups) ? listed(groups, "id").length : "not a list",
              groupRoles: yield* outcome(listGroupRoles({ group_id: MISSING_GROUP_ID })),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.ListOrganizationMemberRoleSourceGroupsHttp,
        Auth0.ListOrganizationRoleMembersHttp,
        Auth0.ListOrganizationRoleGroupsHttp,
        Auth0.ListOrganizationGroupsHttp,
        Auth0.ListOrganizationGroupRolesHttp,
      ),
    ),
  ),
) {}
