import type { ConfigError } from "@distilled.cloud/core/errors";
import { check, Credentials, DEFAULT_API_URL } from "@distilled.cloud/motherduck/Credentials";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { AccessToken } from "./AccessToken.ts";

/**
 * How a MotherDuck binding reaches MotherDuck from its host.
 *
 * MotherDuck signs no workload identity: its docs list access tokens,
 * browser login and SSO (SAML/OIDC, for people), and nothing a workload
 * could exchange (no OIDC federation, no signed requests). So every host
 * takes the key path: the token of an {@link AccessToken} the user
 * declares, kept `Redacted` so it deploys as a secret.
 *
 * The token reaches the host through its `RuntimeContext`: yielding the
 * token's Output stores it at deploy (`runtime.set`) and reads it back at
 * runtime (`runtime.get`), on any host, without naming a host type.
 *
 * NOT exported from index.ts.
 */

/** Runs a distilled MotherDuck call as the account of the bound token. */
export type Authorize = <A, E>(
  effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
) => Effect.Effect<A, E | ConfigError, RuntimeContext>;

/**
 * Bind `token` into the host and get the {@link Authorize} that signs
 * calls with it. The token is read on each call, never when the layer is
 * built, so a host that does not hold it (a sandbox's gateway serving other
 * bindings) fails that call with `ConfigError` instead of failing to start.
 */
export const withToken = Effect.fn(function* (token: AccessToken) {
  const secret: Effect.Effect<unknown> = yield* token.token;
  const authorize: Authorize = (effect) =>
    Effect.gen(function* () {
      const value = yield* secret;
      const text = Redacted.isRedacted(value) ? Redacted.value(value) : value;
      const credentials = yield* check({
        token: Redacted.make(typeof text === "string" ? text : ""),
        apiUrl: DEFAULT_API_URL,
      });
      return yield* effect.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(Credentials, Effect.succeed(credentials)),
            FetchHttpClient.layer,
          ),
        ),
      );
    });
  return authorize;
});
