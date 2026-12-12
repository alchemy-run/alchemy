import * as Auth0 from "@alchemy.run/auth0";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { Acme, AcmeMember, AcmeUsers, WebApp } from "./src/acme.ts";
import JoinAcme from "./src/join-acme.ts";

export default Alchemy.Stack(
  "Auth0OrganizationsExample",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const web = yield* WebApp;
    const users = yield* AcmeUsers;
    const member = yield* AcmeMember;
    const acme = yield* Acme;
    yield* JoinAcme;

    return {
      domain: web.domain,
      webClientId: web.clientId,
      connectionName: users.name,
      organizationId: acme.organizationId,
      memberRoleId: member.roleId,
    };
  }),
);
