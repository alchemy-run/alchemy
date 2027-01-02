import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";
import { oidcConnection } from "./oidc.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connectionscimconfiguration", "live"];

/** The connection's SCIM configuration, or `undefined` when it has none. */
const configurationOf = (connectionId: string) =>
  auth0
    .getScimConfiguration({ id: connectionId })
    .pipe(Effect.catchTag("ScimConfigurationNotFound", () => Effect.undefined));

const app = (props: Omit<Auth0.ConnectionScimConfigurationProps, "connectionId">) =>
  Effect.gen(function* () {
    const connection = yield* oidcConnection("Idp");
    const scim = yield* Auth0.ConnectionScimConfiguration("Scim", {
      connectionId: connection.connectionId,
      ...props,
    });
    return { connection, scim };
  });

test.provider(
  "enable SCIM on an OIDC connection, change its mapping, restore the default, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app({}));
      const { connectionId } = first.connection;
      expect(first.scim.connectionId).toEqual(connectionId);
      expect(first.scim.strategy).toEqual("oidc");
      expect(first.scim.endpoint.endsWith(`/scim/v2/connections/${connectionId}`)).toBe(true);
      const defaults = first.scim.mapping;
      expect(defaults.length).toBeGreaterThan(3);
      expect((yield* configurationOf(connectionId))?.user_id_attribute).toEqual(
        first.scim.userIdAttribute,
      );

      // Update in place: a custom ID attribute and mapping.
      const mapping = [{ auth0: "email", scim: "emails[primary eq true].value" }];
      const second = yield* stack.deploy(app({ userIdAttribute: "userName", mapping }));
      expect(second.scim.mapping).toEqual(mapping);
      const patched = yield* configurationOf(connectionId);
      expect(patched?.user_id_attribute).toEqual("userName");
      expect(patched?.mapping.map((item) => ({ auth0: item.auth0, scim: item.scim }))).toEqual(
        mapping,
      );

      // The mapping left out again: Auth0's default comes back.
      const third = yield* stack.deploy(app({ userIdAttribute: "userName" }));
      expect(third.scim.mapping).toEqual(defaults);

      const provider = yield* Provider.findProvider(Auth0.ConnectionScimConfiguration);
      const listed = yield* provider.list();
      expect(listed.map((configuration) => configuration.connectionId)).toContain(connectionId);

      yield* stack.destroy();
      const gone = yield* auth0.getConnection({ id: connectionId }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "removing SCIM from the stack deletes the configuration and keeps the connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const first = yield* stack.deploy(app({}));
      const { connectionId } = first.connection;
      expect(yield* configurationOf(connectionId)).toBeDefined();

      yield* stack.deploy(oidcConnection("Idp"));
      expect(yield* configurationOf(connectionId)).toBeUndefined();

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
