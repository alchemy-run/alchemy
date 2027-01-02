import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { isList, listed, MISSING_GROUP_ID, outcome } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/** The role the role-side group bindings are bound to. */
export const GroupsRole = Auth0.Role("GroupsRole", {
  description: "Alchemy group bindings test",
});

/**
 * The group bindings on one Action. The Management API creates no groups:
 * they come only from a connection's directory sync (SCIM, Google
 * Workspace), so `group-probes` lists the tenant's groups and the role's
 * (none), and calls every operation on one group with an ID in Auth0's
 * format that no group has. Each answers 404 `NotFound` ("Group not
 * found"), which a missing scope would have answered 403 before, except
 * removing the group from the role, which skips a group that doesn't hold
 * it.
 */
export default class GroupsAction extends Auth0.Action<GroupsAction>()(
  "GroupsBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const listGroups = yield* Auth0.ListGroups();
    const getGroup = yield* Auth0.GetGroup();
    const deleteGroup = yield* Auth0.DeleteGroup();
    const listGroupRoles = yield* Auth0.ListGroupRoles();
    const listGroupMembers = yield* Auth0.ListGroupMembers();
    const assignGroupRoles = yield* Auth0.AssignGroupRoles(GroupsRole);
    const removeGroupRoles = yield* Auth0.RemoveGroupRoles(GroupsRole);
    const assignRoleGroups = yield* Auth0.AssignRoleGroups(GroupsRole);
    const removeRoleGroups = yield* Auth0.RemoveRoleGroups(GroupsRole);
    const listRoleGroups = yield* Auth0.ListRoleGroups(GroupsRole);

    return {
      onExecuteCredentialsExchange: dispatch({
        "group-probes": () =>
          Effect.gen(function* () {
            const id = MISSING_GROUP_ID;
            const groups = yield* listGroups({ per_page: 10 });
            const roleGroups = yield* listRoleGroups({ take: 10 });
            return {
              groups: isList(groups),
              roleGroups: isList(roleGroups) ? listed(roleGroups, "id").length : "not a list",
              getGroup: yield* outcome(getGroup({ id })),
              listGroupRoles: yield* outcome(listGroupRoles({ id, take: 10 })),
              listGroupMembers: yield* outcome(listGroupMembers({ id, take: 10 })),
              assignGroupRoles: yield* outcome(assignGroupRoles({ id })),
              removeGroupRoles: yield* outcome(removeGroupRoles({ id })),
              assignRoleGroups: yield* outcome(assignRoleGroups({ groups: [id] })),
              removeRoleGroups: yield* outcome(removeRoleGroups({ groups: [id] })),
              deleteGroup: yield* outcome(deleteGroup({ id })),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.ListGroupsHttp,
        Auth0.GetGroupHttp,
        Auth0.DeleteGroupHttp,
        Auth0.ListGroupRolesHttp,
        Auth0.ListGroupMembersHttp,
        Auth0.AssignGroupRolesHttp,
        Auth0.RemoveGroupRolesHttp,
        Auth0.AssignRoleGroupsHttp,
        Auth0.RemoveRoleGroupsHttp,
        Auth0.ListRoleGroupsHttp,
      ),
    ),
  ),
) {}
