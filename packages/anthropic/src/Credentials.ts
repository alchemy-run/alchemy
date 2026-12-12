import { Credentials, type Config } from "@distilled.cloud/anthropic/Credentials";
import { ConfigError } from "@distilled.cloud/core/errors";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ANTHROPIC_AUTH_PROVIDER_NAME, type AnthropicResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  credentials,
  DEFAULT_ANTHROPIC_VERSION,
  DEFAULT_API_BASE_URL,
  type Config as CredentialsConfig,
} from "@distilled.cloud/anthropic/Credentials";

const missingApiKey = () =>
  new ConfigError({
    message:
      "Anthropic resources need a Claude API key: add apiKey to the Anthropic profile (alchemy profile edit --add Anthropic) or set ANTHROPIC_API_KEY.",
  });

/**
 * A `Credentials` layer that resolves the workspace's Claude API key from
 * the current Alchemy profile, or from `ANTHROPIC_API_KEY` in the
 * environment.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const resolve = yield* lazyCredentials<AnthropicResolvedCredentials, ConfigError>()(
        ANTHROPIC_AUTH_PROVIDER_NAME,
        (creds) => creds,
      );
      return resolve.pipe(
        Effect.flatMap((creds) =>
          creds.apiKey === undefined
            ? Effect.fail(missingApiKey())
            : Effect.succeed({
                apiKey: creds.apiKey,
                apiBaseUrl: creds.apiBaseUrl,
                version: creds.version,
              } satisfies Config),
        ),
        // `Credentials` has no error channel, so a failed resolution dies
        // here; the engine reports it as `CredentialsRequired`.
        orDieCredentialsUnavailable(ANTHROPIC_AUTH_PROVIDER_NAME),
      );
    }),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from
 * outside wins, otherwise {@link fromAuthProvider}. Deploy with another key
 * with `Anthropic.providers().pipe(Layer.provide(credentials))`.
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
