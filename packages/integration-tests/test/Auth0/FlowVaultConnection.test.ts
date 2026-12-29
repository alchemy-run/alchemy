import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:flowvaultconnection", "live"];

// Dummy credentials: nothing ever calls the endpoint with them.
const FIRST_TOKEN = "alpha-vault-token-one";
const SECOND_TOKEN = "bravo-vault-token-two";
const JWT_SECRET = "alchemy-vault-test-jwt-secret-0123456789";

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const waitUntilGone = (connectionId: string) =>
  oob(auth0.getFlowsVaultConnection({ id: connectionId })).pipe(
    Effect.as("found" as const),
    Effect.catchTag("FlowVaultConnectionNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const bearer = (token: string) =>
  Auth0.FlowVaultConnection("Vault", {
    appId: "HTTP",
    setup: { type: "BEARER", token: Redacted.make(token) },
  });

test.provider(
  "create a vault connection, rotate its credentials, replace it on a new app, list it, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(bearer(FIRST_TOKEN));
      const { connectionId } = first;
      expect(connectionId.startsWith("ac_")).toBe(true);
      expect(Auth0.hasPhysicalNameShape(first.name)).toBe(true);
      expect(first.appId).toEqual("HTTP");
      expect(first.ready).toBe(true);
      expect(first.secretsHash).toBeDefined();

      const fetched = yield* oob(auth0.getFlowsVaultConnection({ id: connectionId }));
      expect(fetched.name).toEqual(first.name);
      expect(fetched.app_id).toEqual("HTTP");
      expect(fetched.ready).toBe(true);
      // Auth0 shows the token masked: its first and last three characters.
      expect(fetched.account_name).toEqual("Bearer alp***one");

      // Redeploying the same credentials sends nothing: the fingerprint stays.
      const same = yield* stack.deploy(bearer(FIRST_TOKEN));
      expect(same.connectionId).toEqual(connectionId);
      const unchanged = yield* oob(auth0.getFlowsVaultConnection({ id: connectionId }));
      expect(unchanged.fingerprint).toEqual(fetched.fingerprint);

      // New credentials update the connection in place.
      const second = yield* stack.deploy(bearer(SECOND_TOKEN));
      expect(second.connectionId).toEqual(connectionId);
      expect(second.secretsHash).not.toEqual(first.secretsHash);
      const rotated = yield* oob(auth0.getFlowsVaultConnection({ id: connectionId }));
      expect(rotated.account_name).toEqual("Bearer bra***two");
      expect(rotated.fingerprint).not.toEqual(fetched.fingerprint);

      const provider = yield* Provider.findProvider(Auth0.FlowVaultConnection);
      const listed = yield* provider.list();
      expect(listed.some((connection) => connection.connectionId === connectionId)).toBe(true);
      expect(listed.every((connection) => Auth0.hasPhysicalNameShape(connection.name))).toBe(true);

      // Another app replaces the connection.
      const third = yield* stack.deploy(
        Auth0.FlowVaultConnection("Vault", {
          appId: "JWT",
          setup: { type: "JWT", algorithm: "HS256", secret: Redacted.make(JWT_SECRET) },
        }),
      );
      expect(third.connectionId).not.toEqual(connectionId);
      expect(third.appId).toEqual("JWT");
      expect(third.ready).toBe(true);
      expect(yield* waitUntilGone(connectionId)).toEqual("gone");
      const replaced = yield* oob(auth0.getFlowsVaultConnection({ id: third.connectionId }));
      expect(replaced.app_id).toEqual("JWT");

      // Under an explicit name kept across the change, the replacement must
      // not find the old connection by that name and take it.
      const name = `alchemy-vault-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 60);
      const named = yield* stack.deploy(
        Auth0.FlowVaultConnection("Vault", {
          name,
          appId: "JWT",
          setup: { type: "JWT", algorithm: "HS256", secret: Redacted.make(JWT_SECRET) },
        }),
      );
      expect(named.connectionId).toEqual(third.connectionId);
      const fourth = yield* stack.deploy(
        Auth0.FlowVaultConnection("Vault", {
          name,
          appId: "HTTP",
          setup: { type: "BEARER", token: Redacted.make(FIRST_TOKEN) },
        }),
      );
      expect(fourth.connectionId).not.toEqual(named.connectionId);
      expect(yield* waitUntilGone(named.connectionId)).toEqual("gone");
      const kept = yield* oob(auth0.getFlowsVaultConnection({ id: fourth.connectionId }));
      expect(kept.name).toEqual(name);
      expect(kept.app_id).toEqual("HTTP");

      yield* stack.destroy();
      expect(yield* waitUntilGone(fourth.connectionId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
