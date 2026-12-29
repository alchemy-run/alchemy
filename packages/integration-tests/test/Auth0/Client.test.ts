import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Drift from "alchemy/Drift";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { deployClientId } from "./deployClient.ts";
import { auth0Api, auth0Applications } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:client", "live"];

const waitUntilGone = (clientId: string) =>
  auth0.getClient({ id: clientId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ClientNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update and delete a single-page application",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Auth0.Client("Spa", {
          appType: "spa",
          description: "Alchemy test SPA",
          callbacks: ["https://app.example.com/callback"],
          allowedLogoutUrls: ["https://app.example.com"],
          webOrigins: ["https://app.example.com"],
          metadata: { team: "identity", tier: "internal" },
        }),
      );
      expect(created.clientId.length).toBeGreaterThan(0);
      expect(created.appType).toEqual("spa");
      expect(created.callbacks).toEqual(["https://app.example.com/callback"]);
      expect(created.metadata).toEqual({ team: "identity", tier: "internal" });
      expect(created.domain).toMatch(/\.auth0\.com$/);

      const fetched = yield* auth0.getClient({ id: created.clientId });
      expect(fetched.name).toEqual(created.name);
      expect(fetched.description).toEqual("Alchemy test SPA");
      expect(fetched.allowed_logout_urls).toEqual(["https://app.example.com"]);
      expect(fetched.web_origins).toEqual(["https://app.example.com"]);
      expect(fetched.client_metadata?.team).toEqual("identity");
      expect(fetched.client_metadata?.[Auth0.alchemyMetadataKeys.stack]).toBeDefined();
      expect(fetched.client_metadata?.[Auth0.alchemyMetadataKeys.stage]).toBeDefined();
      expect(fetched.client_metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Spa");

      // Change the callbacks, drop the logout URLs and the `tier` key, add `env`.
      const updated = yield* stack.deploy(
        Auth0.Client("Spa", {
          appType: "spa",
          description: "Alchemy test SPA, updated",
          callbacks: ["https://app.example.com/callback", "https://app.example.com/cb2"],
          webOrigins: ["https://app.example.com"],
          metadata: { team: "identity", env: "test" },
        }),
      );
      expect(updated.clientId).toEqual(created.clientId);
      expect(updated.metadata).toEqual({ team: "identity", env: "test" });

      const refetched = yield* auth0.getClient({ id: created.clientId });
      expect(refetched.description).toEqual("Alchemy test SPA, updated");
      expect(refetched.callbacks).toEqual([
        "https://app.example.com/callback",
        "https://app.example.com/cb2",
      ]);
      expect(refetched.allowed_logout_urls ?? []).toEqual([]);
      expect(refetched.client_metadata?.tier).toBeUndefined();
      expect(refetched.client_metadata?.env).toEqual("test");
      expect(refetched.client_metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Spa");

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "a Machine to Machine application exposes its secret, is listed and can be looked up",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const m2m = yield* stack.deploy(
        Auth0.Client("Machine", {
          appType: "non_interactive",
          grantTypes: ["client_credentials"],
        }),
      );
      expect(m2m.appType).toEqual("non_interactive");
      expect(m2m.grantTypes).toEqual(["client_credentials"]);
      expect(m2m.clientSecret).toBeDefined();
      expect(Redacted.isRedacted(m2m.clientSecret)).toBe(true);
      expect(Redacted.value(m2m.clientSecret!).length).toBeGreaterThan(20);

      // `list` holds only Alchemy-marked applications: this one, and never
      // the deploy's own application or the global client.
      const provider = yield* Provider.findProvider(Auth0.Client);
      const listed = yield* provider.list();
      const ownClientId = yield* deployClientId;
      expect(listed.some((client) => client.clientId === m2m.clientId)).toBe(true);
      const all = yield* auth0.getClients({ fields: "client_id,global,app_type", per_page: 100 });
      const globalIds = (Array.isArray(all) ? all : [])
        .filter((client) => client.global === true)
        .map((client) => client.client_id);
      expect(globalIds.length).toBeGreaterThan(0);
      expect(listed.some((client) => globalIds.includes(client.clientId))).toBe(false);
      expect(listed.some((client) => client.clientId === ownClientId)).toBe(false);

      yield* expectFound(Auth0.Client.lookup({ clientId: m2m.clientId }), m2m);

      yield* stack.destroy();
      expect(yield* waitUntilGone(m2m.clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "an API's client turns On-Behalf-Of token exchange on and off",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployApiClient = (tokenExchange?: Auth0.ClientProps["tokenExchange"]) =>
        stack.deploy(
          Effect.gen(function* () {
            const api = yield* Auth0.ResourceServer("OboApi", {
              scopes: [{ value: "read:orders", description: "Read orders" }],
            });
            // A `resource_server` client takes no grant types.
            const client = yield* Auth0.Client("OboApiClient", {
              appType: "resource_server",
              resourceServerIdentifier: api.identifier,
              ...(tokenExchange !== undefined ? { tokenExchange } : {}),
            });
            return { api, client };
          }),
        );

      const { api, client } = yield* deployApiClient({
        allow_any_profile_of_type: ["on_behalf_of_token_exchange"],
      });
      expect(client.appType).toEqual("resource_server");
      expect(client.tokenExchange?.allow_any_profile_of_type).toEqual([
        "on_behalf_of_token_exchange",
      ]);
      const fetched = yield* auth0.getClient({ id: client.clientId });
      expect(fetched.resource_server_identifier).toEqual(api.identifier);
      expect(fetched.token_exchange?.allow_any_profile_of_type).toEqual([
        "on_behalf_of_token_exchange",
      ]);

      // Removing the prop turns token exchange off, on the same application.
      const { client: updated } = yield* deployApiClient();
      expect(updated.clientId).toEqual(client.clientId);
      const turnedOff = yield* auth0.getClient({ id: client.clientId });
      expect(turnedOff.token_exchange?.allow_any_profile_of_type ?? []).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(client.clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "moving an API's client to another API replaces the client",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Both APIs stay deployed in every step.
      const deployFor = (owner: "First" | "Second") =>
        stack.deploy(
          Effect.gen(function* () {
            const first = yield* Auth0.ResourceServer("FirstApi", {});
            const second = yield* Auth0.ResourceServer("SecondApi", {});
            const client = yield* Auth0.Client("ApiClient", {
              appType: "resource_server",
              resourceServerIdentifier: (owner === "First" ? first : second).identifier,
            });
            return { first, second, client };
          }),
        );

      const before = yield* deployFor("First");
      const after = yield* deployFor("Second");
      expect(after.client.clientId).not.toEqual(before.client.clientId);
      const fetched = yield* auth0.getClient({ id: after.client.clientId });
      expect(fetched.resource_server_identifier).toEqual(after.second.identifier);
      expect(yield* waitUntilGone(before.client.clientId)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(after.client.clientId)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

test.provider(
  "adopt an application the stack didn't create by its name",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // A new tenant's "Default App": created out of band, with no markers.
      const name = `alchemy-adopt-${stack.stage}`;
      // A leftover from an interrupted run is the same foreign application.
      const existing = yield* auth0.getClients
        .items({ per_page: 100, fields: "client_id,name" })
        .pipe(Stream.runCollect);
      for (const client of Array.from(existing) as auth0.Client[]) {
        if (client.name === name) yield* auth0.deleteClient({ id: client.client_id! });
      }
      const foreign = yield* auth0.createClient({ name, app_type: "spa" });

      const program = (allowAdoption: boolean) =>
        Auth0.Client("Default", {
          name,
          appType: "spa",
          callbacks: ["https://adopted.example.com/callback"],
        }).pipe(adopt(allowAdoption));

      const denied = yield* Effect.result(stack.deploy(program(false)));
      expect(Result.isFailure(denied)).toBe(true);
      if (Result.isFailure(denied)) expect(denied.failure).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(program(true));
      expect(adopted.clientId).toEqual(foreign.client_id);
      const fetched = yield* auth0.getClient({ id: foreign.client_id! });
      expect(fetched.callbacks).toEqual(["https://adopted.example.com/callback"]);
      expect(fetched.client_metadata?.[Auth0.alchemyMetadataKeys.id]).toEqual("Default");

      yield* stack.destroy();
      expect(yield* waitUntilGone(foreign.client_id!)).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

/** Settings no other attribute holds, each declared on one resource. */
const driftProgram = Effect.gen(function* () {
  const web = yield* Auth0.Client("DriftWeb", {
    appType: "spa",
    callbacks: ["https://drift.example.com/callback"],
    allowedLogoutUrls: ["https://drift.example.com"],
  });
  const api = yield* Auth0.ResourceServer("DriftApi", {
    skipConsentForVerifiableFirstPartyClients: true,
  });
  const users = yield* Auth0.Connection("DriftUsers", {
    strategy: "auth0",
    options: { passwordPolicy: "fair" },
  });
  return { web, api, users };
});

test.provider(
  "drift sees a dashboard change to a setting no other attribute holds",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { web, api, users } = yield* stack.deploy(driftProgram);
      expect(web.outOfSync).toEqual([]);
      expect(api.outOfSync).toEqual([]);
      expect(users.outOfSync).toEqual([]);

      const actions = Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
        Effect.provide(stack.state),
        Effect.map((drift) =>
          Object.fromEntries(
            Object.values(drift.resources).map((resource) => [resource.logicalId, resource.action]),
          ),
        ),
      );
      expect(yield* actions).toEqual({
        DriftWeb: "unchanged",
        DriftApi: "unchanged",
        DriftUsers: "unchanged",
      });

      // Someone edits each one in the dashboard.
      yield* auth0.updateClient({
        id: web.clientId,
        allowed_logout_urls: ["https://elsewhere.example.com"],
      });
      yield* auth0.updateResourceServer({
        id: api.resourceServerId,
        skip_consent_for_verifiable_first_party_clients: false,
      });
      const connection = yield* auth0.getConnection({ id: users.connectionId });
      yield* auth0.updateConnection({
        id: users.connectionId,
        options: { ...connection.options, passwordPolicy: "good" } as auth0.UpdateConnectionOptions,
      });
      expect(yield* actions).toEqual({
        DriftWeb: "drifted",
        DriftApi: "drifted",
        DriftUsers: "drifted",
      });

      // Repair writes the declared settings back.
      yield* Drift.repair({ name: stack.name, stage: stack.stage }).pipe(
        Effect.provide(stack.state),
      );
      expect((yield* auth0.getClient({ id: web.clientId })).allowed_logout_urls).toEqual([
        "https://drift.example.com",
      ]);
      expect(yield* actions).toEqual({
        DriftWeb: "unchanged",
        DriftApi: "unchanged",
        DriftUsers: "unchanged",
      });

      yield* stack.destroy();
    }),
  { tags, exclusive: auth0Applications, timeout: 180_000 },
);

test.provider(
  "a metadata value over Auth0's 255 characters is refused, never cut",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const denied = yield* stack
        .deploy(
          Auth0.Client("LongMetadata", { appType: "spa", metadata: { note: "x".repeat(256) } }),
        )
        .pipe(Effect.result);
      expect(Result.isFailure(denied)).toBe(true);
      yield* stack.destroy();
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);
