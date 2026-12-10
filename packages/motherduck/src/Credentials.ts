import { ConfigError } from "@distilled.cloud/core/errors";
import { check, Credentials, DEFAULT_API_URL } from "@distilled.cloud/motherduck/Credentials";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import {
  MOTHERDUCK_AUTH_PROVIDER_NAME,
  type MotherDuckResolvedCredentials,
} from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_URL,
} from "@distilled.cloud/motherduck/Credentials";

/**
 * Build MotherDuck `Credentials` from an explicit access token, to call the
 * distilled SDK as another identity than the profile's, e.g. in tests.
 * `MotherDuck.providers()` resolves its own credentials; to deploy as
 * another identity, set `MOTHERDUCK_TOKEN` or select a profile.
 *
 * @example
 * ```ts
 * SDK.listTokens({ username }).pipe(
 *   Effect.provide(Layer.merge(MotherDuck.fromToken({ accessToken }), FetchHttpClient.layer)),
 * )
 * ```
 */
export const fromToken = (input: {
  accessToken: string | Redacted.Redacted<string>;
  apiBaseUrl?: string;
}) =>
  Layer.succeed(
    Credentials,
    check({
      token:
        typeof input.accessToken === "string"
          ? Redacted.make(input.accessToken)
          : input.accessToken,
      apiUrl: input.apiBaseUrl ?? DEFAULT_API_URL,
    }).pipe(orDieCredentialsUnavailable(MOTHERDUCK_AUTH_PROVIDER_NAME)),
  );

/**
 * Build MotherDuck `Credentials` that resolve through the Alchemy
 * AuthProvider: environment credentials (`MOTHERDUCK_TOKEN`) when present,
 * otherwise the selected profile. Resolution is deferred until the first API
 * call, so building the provider layers never needs a profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<MotherDuckResolvedCredentials, ConfigError>()(
      MOTHERDUCK_AUTH_PROVIDER_NAME,
      (creds) => ({ token: creds.accessToken, apiUrl: creds.apiBaseUrl }),
    ).pipe(
      // `Credentials` has no error channel, so a failed resolution dies
      // here; the engine reports it as `CredentialsRequired`.
      Effect.map((resolve) =>
        resolve.pipe(
          Effect.flatMap(check),
          orDieCredentialsUnavailable(MOTHERDUCK_AUTH_PROVIDER_NAME),
        ),
      ),
    ),
  );
