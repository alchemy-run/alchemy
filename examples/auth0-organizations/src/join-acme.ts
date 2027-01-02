import * as Auth0 from "@alchemy.run/auth0";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Acme, AcmeMember, AcmeUsers } from "./acme.ts";

/** What the `post-user-registration` handler reads of Auth0's `event`. */
interface PostUserRegistrationEvent {
  readonly connection: { readonly id: string };
  readonly user: { readonly user_id: string };
}

/**
 * Runs after a user signs up. Everyone who signs up through Acme's
 * connection joins the Acme organization with the member role.
 *
 * Auth0 runs every `post-user-registration` Action for every sign-up on the
 * tenant, so the handler returns at once for other connections.
 */
export default class JoinAcme extends Auth0.Action<JoinAcme>()(
  "JoinAcme",
  Effect.gen(function* () {
    const users = yield* AcmeUsers;
    const member = yield* AcmeMember;
    return {
      main: import.meta.url,
      trigger: "post-user-registration" as const,
      env: { CONNECTION_ID: users.connectionId, ROLE_ID: member.roleId },
    };
  }),
  Effect.gen(function* () {
    const addMembers = yield* Auth0.AddOrganizationMembers(Acme);
    const assignRoles = yield* Auth0.AssignOrganizationMemberRoles(Acme);
    return {
      onExecutePostUserRegistration: (event: PostUserRegistrationEvent, _api: unknown) =>
        Effect.gen(function* () {
          const connectionId = yield* Config.String("CONNECTION_ID");
          if (event.connection.id !== connectionId) return;
          const roleId = yield* Config.String("ROLE_ID");
          yield* addMembers({ members: [event.user.user_id] });
          yield* assignRoles({ user_id: event.user.user_id, roles: [roleId] });
        }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Auth0.AddOrganizationMembersHttp, Auth0.AssignOrganizationMemberRolesHttp),
    ),
  ),
) {}
