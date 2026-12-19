import { check, Credentials, DEFAULT_BASE_URLS } from "@distilled.cloud/bunny/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { BUNNY_AUTH_PROVIDER_NAME, type BunnyResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  credentials,
  DEFAULT_BASE_URLS,
  StorageCredentials,
  storageCredentials,
  type Config as CredentialsConfig,
  type StorageConfig as StorageCredentialsConfig,
} from "@distilled.cloud/bunny/Credentials";

/**
 * Build a `Credentials` layer that resolves the bunny.net account API key via
 * the Alchemy AuthProvider: `BUNNYNET_API_KEY` when present, otherwise the
 * selected profile. Resolution waits for the first API call, so building the
 * provider layers never needs a profile.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    // `Credentials` has no error channel: a failed resolution dies, and the
    // engine reports it as `CredentialsRequired`.
    lazyCredentials<BunnyResolvedCredentials>()(BUNNY_AUTH_PROVIDER_NAME, (creds) => creds).pipe(
      Effect.map((resolve) =>
        resolve.pipe(
          Effect.flatMap((creds) =>
            check({
              apiKey: creds.apiKey,
              baseUrls: { ...DEFAULT_BASE_URLS, api: creds.apiBaseUrl },
            }),
          ),
          Effect.orDie,
        ),
      ),
    ),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from
 * outside wins, otherwise {@link fromAuthProvider}. Deploy with another key
 * with `Bunny.providers().pipe(Layer.provide(Bunny.credentials({ apiKey })))`.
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
