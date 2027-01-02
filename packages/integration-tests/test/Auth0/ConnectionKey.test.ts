import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { auth0Api } from "./limit.ts";
import { oidcConnection } from "./oidc.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connectionkey", "live"];

/**
 * Auth0 provisions connection keys at most 5 times a day per tenant
 * (`POST /connections/{id}/keys` answers 429 "Endpoint limit has been
 * reached" with `x-ratelimit-limit: 5` and a `retry-after` of about a day,
 * `ConnectionKeysLimitReached`), and every run of this test provisions one.
 * Set `AUTH0_TEST_CONNECTION_KEY=1` to run it.
 */
const enabled = !!process.env.AUTH0_TEST_CONNECTION_KEY;

/** An out-of-band call that waits out the tenant-wide 429 other suites cause. */
const oob = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

const app = (signingAlg: Auth0.ConnectionKeySigningAlgorithm) =>
  Effect.gen(function* () {
    const connection = yield* oidcConnection("Idp");
    const key = yield* Auth0.ConnectionKey("IdpKey", {
      connectionId: connection.connectionId,
      signingAlg,
    });
    return { connection, key };
  });

test.provider.skipIf(!enabled)(
  "provision a connection's signing key, redeploy it unchanged, and forget it with the connection",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app("RS256"));
      const { connectionId } = first.connection;
      expect(first.key.connectionId).toEqual(connectionId);
      expect(first.key.keyUse).toEqual("signing");
      expect(first.key.algorithm).toEqual("RS256");
      expect(first.key.cert.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);

      const keys = yield* oob(auth0.getKeys({ id: connectionId }));
      expect(keys.map((key) => key.kid)).toContain(first.key.kid);

      // Redeploying observes the key and provisions nothing.
      const same = yield* stack.deploy(app("RS256"));
      expect(same.key.kid).toEqual(first.key.kid);
      expect((yield* oob(auth0.getKeys({ id: connectionId }))).length).toEqual(keys.length);

      // Keys are only ever the stack's through its state.
      const provider = yield* Provider.findProvider(Auth0.ConnectionKey);
      expect(yield* provider.list()).toEqual([]);

      // No delete API: the key goes with its connection.
      yield* stack.destroy();
      const gone = yield* oob(auth0.getKeys({ id: connectionId })).pipe(
        Effect.as("found" as const),
        Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (status) => status === "gone",
          times: 10,
        }),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
