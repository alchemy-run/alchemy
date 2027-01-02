import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";

// Declared in their own module because both the Stack and the Action use
// them: the Action's bindings are bound to the organization, and its
// secrets carry the connection's and the role's IDs.

/** The web app Acme's people sign up and log in to. */
export const WebApp = Auth0.Client("WebApp", {
  appType: "regular_web",
  callbacks: ["http://localhost:3000/callback"],
  allowedLogoutUrls: ["http://localhost:3000"],
  organizationUsage: "allow",
});

/** The database connection Acme's people sign up with, offered by the web app. */
export const AcmeUsers = Auth0.Connection(
  "AcmeUsers",
  Effect.gen(function* () {
    const web = yield* WebApp;
    return { strategy: "auth0", enabledClients: [web.clientId] };
  }),
);

/** The role every new Acme member gets. */
export const AcmeMember = Auth0.Role("AcmeMember", {
  description: "A member of Acme Corp",
});

/** Acme, a business customer, whose members log in with the database connection. */
export const Acme = Auth0.Organization(
  "Acme",
  Effect.gen(function* () {
    const users = yield* AcmeUsers;
    return {
      displayName: "Acme Corp",
      enabledConnections: [{ connectionId: users.connectionId }],
    };
  }),
);
