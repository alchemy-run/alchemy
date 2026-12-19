import { check, Credentials, type Config } from "@distilled.cloud/braintrust/Credentials";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  BRAINTRUST_AUTH_PROVIDER_NAME,
  type BraintrustResolvedCredentials,
} from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
  fromApiKey,
} from "@distilled.cloud/braintrust/Credentials";

/**
 * Build a `Credentials` layer that resolves Braintrust credentials through
 * the Alchemy AuthProvider: `BRAINTRUST_API_KEY` (and `BRAINTRUST_API_URL`,
 * an `https://` origin such as `https://api-eu.braintrust.dev`) when set, otherwise the
 * selected profile. Resolution is deferred until the first API call, so
 * building the provider layers never needs a profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<BraintrustResolvedCredentials>()(
      BRAINTRUST_AUTH_PROVIDER_NAME,
      (creds): Config => ({ apiKey: creds.apiKey, apiBaseUrl: creds.apiBaseUrl }),
    ).pipe(
      Effect.map((resolve) =>
        resolve.pipe(
          Effect.flatMap(check),
          // `Credentials` has no error channel: a failed resolution or a bad
          // API URL dies, and the engine reports it as `CredentialsRequired`.
          orDieCredentialsUnavailable(BRAINTRUST_AUTH_PROVIDER_NAME),
        ),
      ),
    ),
  );
