import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { auth0Api, auth0Applications } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connection", "live"];

const waitUntilGone = (connectionId: string) =>
  auth0.getConnection({ id: connectionId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/** Client IDs of the applications the connection is enabled for, as Auth0 holds them. */
const enabledClientsOf = (connectionId: string) =>
  auth0.getConnectionClients.items({ id: connectionId, take: 50 }).pipe(
    Stream.runCollect,
    Effect.map((clients) => Array.from(clients, (client) => client.client_id)),
  );

/**
 * Two single-page apps and a database connection enabled for some of them.
 * Both apps stay deployed in every step.
 */
const clients = Effect.gen(function* () {
  const webA = yield* Auth0.Client("WebA", {
    appType: "spa",
    callbacks: ["https://a.example.com/callback"],
  });
  const webB = yield* Auth0.Client("WebB", {
    appType: "spa",
    callbacks: ["https://b.example.com/callback"],
  });
  return { webA, webB };
});

const app = (
  enabledFor: ReadonlyArray<"WebA" | "WebB">,
  settings: Pick<Auth0.ConnectionProps, "displayName" | "options" | "metadata">,
) =>
  Effect.gen(function* () {
    const { webA, webB } = yield* clients;
    const byName = { WebA: webA, WebB: webB };
    const connection = yield* Auth0.Connection("Users", {
      strategy: "auth0",
      ...settings,
      enabledClients: enabledFor.map((name) => byName[name].clientId),
    });
    return { webA, webB, connection };
  });

test.provider(
  "create, update and delete a database connection and its enabled applications",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Auth0 enables every existing connection for a newly created
      // application (the tenant's `enable_client_connections` default), so
      // both apps exist before the connection does.
      yield* stack.deploy(clients);
      const first = yield* stack.deploy(
        app(["WebA"], {
          displayName: "Alchemy users",
          options: { passwordPolicy: "fair" },
          metadata: { team: "identity", tier: "internal" },
        }),
      );
      const { connection } = first;
      expect(connection.connectionId).toMatch(/^con_/);
      expect(connection.name).toMatch(/^[a-zA-Z0-9](-?[a-zA-Z0-9])*$/);
      expect(connection.strategy).toEqual("auth0");
      expect(connection.displayName).toEqual("Alchemy users");
      expect(connection.enabledClients).toEqual([first.webA.clientId]);
      expect(connection.metadata).toEqual({ team: "identity", tier: "internal" });

      const fetched = yield* auth0.getConnection({ id: connection.connectionId });
      expect(fetched.name).toEqual(connection.name);
      expect(fetched.display_name).toEqual("Alchemy users");
      expect(fetched.options?.passwordPolicy).toEqual("fair");
      expect(fetched.metadata?.team).toEqual("identity");
      expect(fetched.metadata?.[Auth0.alchemyMetadataKeys.stack]).toBeDefined();
      expect(fetched.metadata?.[Auth0.alchemyMetadataKeys.stage]).toBeDefined();
      expect(fetched.metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Users");
      const enabled = yield* enabledClientsOf(connection.connectionId);
      expect(enabled).toContain(first.webA.clientId);
      expect(enabled).not.toContain(first.webB.clientId);
      // Options Auth0 filled in on create, kept by the merged options update.
      const defaultKeys = Object.keys(fetched.options ?? {}).filter(
        (key) => key !== "passwordPolicy",
      );

      // Change the display name and the password policy, enable the second
      // app, drop the `tier` key and add `env`.
      const second = yield* stack.deploy(
        app(["WebA", "WebB"], {
          displayName: "Alchemy users, updated",
          options: { passwordPolicy: "good", password_complexity_options: { min_length: 10 } },
          metadata: { team: "identity", env: "test" },
        }),
      );
      expect(second.connection.connectionId).toEqual(connection.connectionId);
      expect(second.connection.enabledClients).toEqual(
        [second.webA.clientId, second.webB.clientId].sort(),
      );
      expect(second.connection.metadata).toEqual({ team: "identity", env: "test" });

      const refetched = yield* auth0.getConnection({ id: connection.connectionId });
      expect(refetched.display_name).toEqual("Alchemy users, updated");
      expect(refetched.options?.passwordPolicy).toEqual("good");
      expect(refetched.options?.password_complexity_options).toEqual({ min_length: 10 });
      for (const key of defaultKeys) expect(Object.keys(refetched.options ?? {})).toContain(key);
      expect(refetched.metadata?.tier).toBeUndefined();
      expect(refetched.metadata?.env).toEqual("test");
      expect(refetched.metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Users");
      const enabledBoth = yield* enabledClientsOf(connection.connectionId);
      expect(enabledBoth).toContain(second.webA.clientId);
      expect(enabledBoth).toContain(second.webB.clientId);

      // Disable the first app on the connection; the app itself stays.
      const third = yield* stack.deploy(
        app(["WebB"], {
          displayName: "Alchemy users, updated",
          options: { passwordPolicy: "good", password_complexity_options: { min_length: 10 } },
          metadata: { team: "identity", env: "test" },
        }),
      );
      expect(third.connection.enabledClients).toEqual([third.webB.clientId]);
      const enabledB = yield* enabledClientsOf(connection.connectionId);
      expect(enabledB).toContain(third.webB.clientId);
      expect(enabledB).not.toContain(third.webA.clientId);

      // `list` holds only Alchemy-marked connections: this one, never the
      // tenant's default database or Google connections.
      const provider = yield* Provider.findProvider(Auth0.Connection);
      const listed = yield* provider.list();
      expect(listed.some((c) => c.connectionId === connection.connectionId)).toBe(true);
      expect(listed.some((c) => c.name === "Username-Password-Authentication")).toBe(false);
      expect(listed.some((c) => c.name === "google-oauth2")).toBe(false);

      // Applications created elsewhere in the run can be enabled for every
      // connection (the tenant's `enable_client_connections` flag), so the
      // enabled clients are not compared.
      yield* expectFound(Auth0.Connection.lookup({ name: connection.name }), third.connection, {
        ignore: ["enabledClients"],
      });

      yield* stack.destroy();
      expect(yield* waitUntilGone(connection.connectionId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "a Redacted secret in a connection's options reaches Auth0 revealed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // A social connection with made-up credentials: nobody can log in
      // through it, and Auth0 doesn't check them when it stores them.
      const secret = "alchemy-test-not-a-real-secret";
      const { connection } = yield* stack.deploy(
        Effect.gen(function* () {
          const connection = yield* Auth0.Connection("RedactedSecret", {
            strategy: "google-oauth2",
            options: {
              client_id: "alchemy-test.apps.googleusercontent.com",
              client_secret: Redacted.make(secret),
            } as Auth0.ConnectionOptions,
          });
          return { connection };
        }),
      );

      const observed = yield* auth0.getConnection({ id: connection.connectionId });
      const options = observed.options as Record<string, unknown> | undefined;
      // Never print the value: compare it.
      expect(options?.client_secret === secret).toBe(true);

      yield* stack.destroy();
      expect(yield* waitUntilGone(connection.connectionId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a strategy change under the same name replaces the connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // An explicit name kept across the change: the replacement must not
      // find the old connection by that name and take it.
      const name = `alchemy-strategy-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 60);
      const deployWith = (strategy: "auth0" | "google-oauth2") =>
        stack.deploy(
          Auth0.Connection("Strategy", {
            name,
            strategy,
            ...(strategy === "google-oauth2"
              ? {
                  options: {
                    client_id: "alchemy-test.apps.googleusercontent.com",
                    client_secret: Redacted.make("alchemy-test-not-a-real-secret"),
                  } as Auth0.ConnectionOptions,
                }
              : {}),
          }),
        );

      const database = yield* deployWith("auth0");
      expect(database.strategy).toEqual("auth0");

      const google = yield* deployWith("google-oauth2");
      expect(google.connectionId).not.toEqual(database.connectionId);
      expect(google.name).toEqual(name);
      expect(google.strategy).toEqual("google-oauth2");
      const fetched = yield* auth0.getConnection({ id: google.connectionId });
      expect(fetched.strategy).toEqual("google-oauth2");
      expect(yield* waitUntilGone(database.connectionId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(google.connectionId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

/** The tenant's own Google login, unless it has none or a stack made it. */
const defaultGoogle = Effect.gen(function* () {
  const found = yield* auth0.getConnections
    .items({ strategy: ["google-oauth2"], name: "google-oauth2" })
    .pipe(Stream.runCollect);
  const id = (Array.from(found) as auth0.ConnectionForList[])[0]?.id;
  if (id === undefined) return undefined;
  const connection = yield* auth0.getConnection({ id });
  if (connection.metadata?.[Auth0.alchemyMetadataKeys.id] !== undefined) return undefined;
  return { connection, enabledClients: yield* enabledClientsOf(id) };
});

/** Create the tenant's Google login again, as it was before a test took it over. */
const putBackGoogle = Effect.fn(function* (before: Effect.Success<typeof defaultGoogle>) {
  if (before === undefined) return;
  const { connection, enabledClients } = before;
  const created = yield* auth0.createConnection({
    name: "google-oauth2",
    strategy: "google-oauth2",
    options: connection.options as auth0.ConnectionPropertiesOptions,
    display_name: connection.display_name,
    is_domain_connection: connection.is_domain_connection,
    show_as_button: connection.show_as_button,
    metadata: connection.metadata,
  });
  if (enabledClients.length > 0) {
    yield* auth0.patchClients({
      id: created.id!,
      body: enabledClients.map((client_id) => ({ client_id, status: true })),
    });
  }
});

test.provider(
  "adopt and update the tenant's google-oauth2 connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* defaultGoogle;

      // Google sign-in on your own OAuth client keeps the default's name.
      // Adopted when the tenant still has its default, created otherwise.
      const deployWith = (clientId: string) =>
        stack.deploy(
          Auth0.Connection("Google", {
            name: "google-oauth2",
            strategy: "google-oauth2",
            options: {
              client_id: clientId,
              client_secret: Redacted.make("alchemy-test-not-a-real-secret"),
            } as Auth0.ConnectionOptions,
          }).pipe(adopt(true)),
        );

      yield* Effect.gen(function* () {
        const first = yield* deployWith("first.apps.googleusercontent.com");
        expect(first.name).toEqual("google-oauth2");
        const second = yield* deployWith("second.apps.googleusercontent.com");
        expect(second.connectionId).toEqual(first.connectionId);
        const fetched = yield* auth0.getConnection({ id: second.connectionId });
        expect(fetched.options?.client_id).toEqual("second.apps.googleusercontent.com");
        expect(fetched.metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Google");

        // This stack's own connection now: destroy deletes it.
        yield* stack.destroy();
        expect(yield* waitUntilGone(second.connectionId)).toEqual("gone");
      }).pipe(
        // Whatever happened, the tenant gets its own Google login back.
        Effect.ensuring(stack.destroy().pipe(Effect.andThen(putBackGoogle(before)), Effect.orDie)),
      );
      if (before !== undefined) {
        const after = yield* defaultGoogle;
        expect(after?.connection.options).toEqual(before.connection.options);
        expect(after?.enabledClients).toEqual(before.enabledClients);
      }
    }),
  { tags, exclusive: "auth0:google-oauth2", timeout: 120_000 },
);

test.provider(
  "a connection that lists no enabled applications leaves other stacks' ones alone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      yield* stack.deploy(clients);
      const listed = yield* stack.deploy(app(["WebA"], {}));
      const connectionId = listed.connection.connectionId;
      // Another stack enables its own application on the shared connection.
      yield* auth0.patchClients({
        id: connectionId,
        body: [{ client_id: listed.webB.clientId, status: true }],
      });

      // This stack stops listing its application: only that one is disabled.
      const unlisted = () =>
        stack.deploy(
          Effect.gen(function* () {
            const { webA, webB } = yield* clients;
            const connection = yield* Auth0.Connection("Users", { strategy: "auth0" });
            return { webA, webB, connection };
          }),
        );
      const first = yield* unlisted();
      const enabled = yield* enabledClientsOf(connectionId);
      expect(enabled).not.toContain(first.webA.clientId);
      expect(enabled).toContain(first.webB.clientId);
      // The other stack's application is not this stack's state.
      expect(first.connection.enabledClients).not.toContain(first.webB.clientId);
      const again = yield* unlisted();
      expect(again.connection.enabledClients).not.toContain(again.webB.clientId);

      yield* stack.destroy();
      expect(yield* waitUntilGone(connectionId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);
