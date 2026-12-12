import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { listed, MISSING_GROUP_ID, outcome, scenarioEmail } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/** The organization the invitation bindings are bound to. */
export const OrgInvitationsOrganization = Auth0.Organization("OrgInvitationsOrganization", {
  displayName: "Alchemy organization invitation bindings",
});

/**
 * The application invitations send the invitee to: Auth0 resolves the
 * invitation link from its login initiation endpoint.
 */
export const OrgInvitationsClient = Auth0.Client("OrgInvitationsClient", {
  appType: "regular_web",
  initiateLoginUri: "https://example.com/login",
  callbacks: ["https://example.com/callback"],
  organizationUsage: "allow",
});

/** The role the group role probes name. */
export const OrgInvitationsRole = Auth0.Role("OrgInvitationsRole", {
  description: "Alchemy organization invitation bindings test",
});

/**
 * The organization invitation bindings on one Action, with the
 * organization group role writes. `org-invitations` invites an `example.com` address
 * without sending mail, reads the invitation back, deletes it, assigns and
 * removes a role on a group that does not exist (groups come only from
 * directory sync). The invitation's client
 * and the role reach the handler as secrets.
 */
export default class OrgInvitationsAction extends Auth0.Action<OrgInvitationsAction>()(
  "OrgInvitationsBatchAction",
  Effect.gen(function* () {
    const client = yield* OrgInvitationsClient;
    const role = yield* OrgInvitationsRole;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { INVITE_CLIENT: client.clientId, ROLE_ID: role.roleId },
    };
  }),
  Effect.gen(function* () {
    const createInvitation = yield* Auth0.CreateOrganizationInvitation(OrgInvitationsOrganization);
    const getInvitation = yield* Auth0.GetOrganizationInvitation(OrgInvitationsOrganization);
    const listInvitations = yield* Auth0.ListOrganizationInvitations(OrgInvitationsOrganization);
    const deleteInvitation = yield* Auth0.DeleteOrganizationInvitation(OrgInvitationsOrganization);
    const assignGroupRoles = yield* Auth0.AssignOrganizationGroupRoles(OrgInvitationsOrganization);
    const removeGroupRoles = yield* Auth0.RemoveOrganizationGroupRoles(OrgInvitationsOrganization);

    return {
      onExecuteCredentialsExchange: dispatch({
        "org-invitations": (event) =>
          Effect.gen(function* () {
            const email = scenarioEmail("orginvite", event.client.client_id);
            const roleId = event.secrets["ROLE_ID"] ?? "";
            // An earlier attempt's invitation: delete it.
            const before = yield* listInvitations({ per_page: 50 });
            for (const stale of Array.isArray(before) ? before : (before.invitations ?? [])) {
              if (stale.invitee?.email === email && stale.id !== undefined) {
                yield* deleteInvitation({ invitation_id: stale.id });
              }
            }
            const created = yield* createInvitation({
              inviter: { name: "Alchemy" },
              invitee: { email },
              client_id: event.secrets["INVITE_CLIENT"] ?? "",
              send_invitation_email: false,
            });
            const id = created.id ?? "";
            const read = yield* getInvitation({ invitation_id: id });
            const after = listed(yield* listInvitations({ per_page: 50 }), "id");
            yield* deleteInvitation({ invitation_id: id });
            const gone = yield* outcome(getInvitation({ invitation_id: id }));
            return {
              created: id.startsWith("uinv_"),
              readEmail: read.invitee?.email === email,
              listed: after.includes(id),
              gone,
              assignGroupRoles: yield* outcome(
                assignGroupRoles({ group_id: MISSING_GROUP_ID, roles: [roleId] }),
              ),
              removeGroupRoles: yield* outcome(
                removeGroupRoles({ group_id: MISSING_GROUP_ID, roles: [roleId] }),
              ),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateOrganizationInvitationHttp,
        Auth0.GetOrganizationInvitationHttp,
        Auth0.ListOrganizationInvitationsHttp,
        Auth0.DeleteOrganizationInvitationHttp,
        Auth0.AssignOrganizationGroupRolesHttp,
        Auth0.RemoveOrganizationGroupRolesHttp,
      ),
    ),
  ),
) {}
