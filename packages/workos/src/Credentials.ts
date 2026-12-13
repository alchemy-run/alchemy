import { Credentials } from "@distilled.cloud/workos/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { WORKOS_AUTH_PROVIDER_NAME, type WorkOSResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/workos/Credentials";

/**
 * Build a Credentials layer from an explicit API key. Useful for tests
 * or when the caller already has a key in hand.
 */
export const fromApiKey = (apiKey: string | Redacted.Redacted<string>, apiBaseUrl?: string) =>
  Layer.succeed(
    Credentials,
    Effect.succeed({
      apiKey: typeof apiKey === "string" ? Redacted.make(apiKey) : apiKey,
      apiBaseUrl: apiBaseUrl ?? "https://api.workos.com",
    }),
  );

/**
 * Build the Credentials layer that resolves WorkOS credentials via the
 * Alchemy AuthProvider using the configured profile (defaults to
 * "default", selected by the current Alchemy profile).
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    // Credentials has no error channel: a failed resolution dies, and the
    // engine reports it as CredentialsRequired.
    lazyCredentials<WorkOSResolvedCredentials>()(WORKOS_AUTH_PROVIDER_NAME, (creds) => ({
      apiKey: creds.apiKey,
      apiBaseUrl: creds.apiBaseUrl,
    })).pipe(Effect.map(Effect.orDie)),
  );

/**
 * The credentials providers() uses: a Credentials provided from outside
 * wins, otherwise fromAuthProvider(). Deploy with another key with
 * WorkOS.providers().pipe(Layer.provide(WorkOS.fromApiKey(...))).
 */
export const providedOrDefault = () =>
  // A fresh layer per call: layers are memoized by identity, so a shared
  // instance built once with nothing provided would shadow a provided one.
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
