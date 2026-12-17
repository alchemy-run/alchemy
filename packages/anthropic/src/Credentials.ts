import { Credentials, type Config } from "@distilled.cloud/anthropic/Credentials";
import { ConfigError } from "@distilled.cloud/core/errors";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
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

const missingAdminApiKey = () =>
  new ConfigError({
    message:
      "Anthropic organization resources (workspaces, members, invites, rate limits) need an Admin API key: add adminApiKey to the Anthropic profile (alchemy profile edit --reconfigure Anthropic) or set ANTHROPIC_ADMIN_API_KEY. An organization admin creates one in the Console under Settings, Admin keys.",
  });

/**
 * The organization's Admin API key, as the credentials the Admin API
 * operations run with. A separate service from `Credentials` because a
 * stack usually holds both: a workspace's key for what lives in the
 * workspace, and an admin key for the organization around it.
 */
export class AdminCredentials extends Context.Service<AdminCredentials, Effect.Effect<Config>>()(
  "Anthropic.AdminCredentials",
) {}

/**
 * An `AdminCredentials` layer that resolves the Admin API key from the
 * current Alchemy profile, or from `ANTHROPIC_ADMIN_API_KEY` in the
 * environment. A missing key fails the first organization call, not the
 * layer, so a stack with no organization resources never needs one.
 */
export const adminFromAuthProvider = () =>
  Layer.effect(
    AdminCredentials,
    Effect.gen(function* () {
      const resolve = yield* lazyCredentials<AnthropicResolvedCredentials, ConfigError>()(
        ANTHROPIC_AUTH_PROVIDER_NAME,
        (creds) => creds,
      );
      return resolve.pipe(
        Effect.flatMap((creds) =>
          creds.adminApiKey === undefined
            ? Effect.fail(missingAdminApiKey())
            : Effect.succeed({
                apiKey: creds.adminApiKey,
                apiBaseUrl: creds.apiBaseUrl,
                version: creds.version,
              } satisfies Config),
        ),
        orDieCredentialsUnavailable(ANTHROPIC_AUTH_PROVIDER_NAME),
      );
    }),
  );

/** `AdminCredentials` provided from outside wins, otherwise {@link adminFromAuthProvider}. */
export const adminProvidedOrDefault = () =>
  AdminCredentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided)
        ? Layer.succeed(AdminCredentials, provided.value)
        : adminFromAuthProvider(),
    ),
    Layer.unwrap,
  );

/**
 * Runs an Admin API call with the organization's Admin API key in place of
 * the workspace's key. Every organization resource wraps its calls in it;
 * use it for your own calls to `@distilled.cloud/anthropic/organizations`.
 */
export const asAdmin = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, Exclude<R, Credentials> | AdminCredentials> =>
  Effect.flatMap(Effect.service(AdminCredentials), (admin) =>
    effect.pipe(Effect.provideService(Credentials, admin)),
  );
