import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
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
      const ownClientId = Option.getOrUndefined(
        yield* Config.option(Config.String("AUTH0_CLIENT_ID")),
      );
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
