import { Credentials, toConfig } from "@distilled.cloud/railway";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RAILWAY_AUTH_PROVIDER_NAME, type RailwayResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromApiToken,
  CredentialsFromEnv,
  CredentialsFromProjectToken,
  DEFAULT_API_BASE_URL,
  type Config as CredentialsConfig,
  type TokenKind,
} from "@distilled.cloud/railway";

/**
 * Build a `Credentials` layer that resolves Railway credentials via the
 * current Alchemy profile, or directly from environment variables in CI.
 *
 * Maps onto `@distilled.cloud/railway`'s `{ token, tokenKind, apiBaseUrl }`
 * shape. From the environment, it reads a project token in `RAILWAY_TOKEN` or
 * an account or workspace token in `RAILWAY_API_TOKEN`; when both are set,
 * `RAILWAY_TOKEN` wins as a project token, matching the Railway CLI.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    // `Credentials` has no error channel: a failed resolution dies, and the
    // engine reports it as `CredentialsRequired`.
    lazyCredentials<RailwayResolvedCredentials>()(RAILWAY_AUTH_PROVIDER_NAME, (creds) =>
      toConfig({
        token: creds.token,
        tokenKind: creds.tokenKind,
        apiBaseUrl: creds.apiBaseUrl,
      }),
    ).pipe(Effect.map(Effect.orDie)),
  );
