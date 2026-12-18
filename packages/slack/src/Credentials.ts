import { ConfigError } from "@distilled.cloud/core/errors";
import { Credentials, type Config } from "@distilled.cloud/slack/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { SLACK_AUTH_PROVIDER_NAME, type SlackResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/slack/Credentials";

/**
 * The Slack credentials Alchemy resolved from the profile (or CI env), with
 * every token kind. Resources that need something other than the bot token
 * — `Slack.App` uses the app configuration token — read it here.
 */
export class SlackAuthCredentials extends Context.Service<
  SlackAuthCredentials,
  Effect.Effect<SlackResolvedCredentials, ConfigError>
>()("Slack.AuthCredentials") {}

/**
 * Credentials layers resolved through the Alchemy AuthProvider: the distilled
 * `Credentials` (the bot token every Slack operation defaults to) and
 * {@link SlackAuthCredentials} (all tokens). Resolution is deferred until the
 * first call and cached until the app configuration token is due to rotate.
 */
export const fromAuthProvider = () =>
  Layer.mergeAll(
    Layer.effect(
      SlackAuthCredentials,
      lazyCredentials<SlackResolvedCredentials, ConfigError>()(
        SLACK_AUTH_PROVIDER_NAME,
        (creds) => creds,
        { expiresAt: soonestExpiry },
      ),
    ),
    Layer.effect(
      Credentials,
      lazyCredentials<SlackResolvedCredentials, ConfigError>()(
        SLACK_AUTH_PROVIDER_NAME,
        (creds): Config => ({ token: creds.botToken, apiBaseUrl: creds.apiBaseUrl }),
        { expiresAt: soonestExpiry },
        // `Credentials` has no error channel: a failed resolution dies, and
        // the engine reports it as `CredentialsRequired`.
      ).pipe(Effect.map(Effect.orDie)),
    ),
  );

/** When the first of the profile's expiring tokens is due to rotate. */
const soonestExpiry = (creds: SlackResolvedCredentials) => {
  const times = [creds.appConfig?.expiresAt, creds.developer?.expiresAt].filter(
    (time) => time !== undefined,
  );
  return times.length === 0 ? undefined : Math.min(...times);
};

/** A distilled `Credentials` config for one token. */
export const tokenConfig = (token: Redacted.Redacted<string>, apiBaseUrl: string): Config => ({
  token,
  apiBaseUrl,
});

/** The profile can't manage apps: it neither signed in nor holds a configuration token. */
export const missingAppConfigToken = () =>
  `Slack.App needs a signed-in Slack profile. Run \`alchemy profile edit --add Slack\` and choose "Sign in".`;

/** The profile did not sign in, so it has no developer token. */
export const missingDeveloperToken = () =>
  `Installing a Slack app needs a signed-in Slack profile. Run \`alchemy profile edit --add Slack\` and choose "Sign in", or set SLACK_SERVICE_TOKEN.`;

/**
 * Run a Slack operation on the App Manifest API: as the developer token a
 * sign-in stored, or else as an app configuration token. Fails with the
 * distilled `ConfigError` when the profile has neither.
 */
export const withAppConfigToken = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const resolve = yield* SlackAuthCredentials;
    const creds = yield* resolve;
    const token = creds.developer?.token ?? creds.appConfig?.token;
    if (token === undefined) {
      return yield* new ConfigError({ message: missingAppConfigToken() });
    }
    return yield* effect.pipe(
      Effect.provideService(Credentials, Effect.succeed(tokenConfig(token, creds.apiBaseUrl))),
    );
  });

/**
 * Run a Slack operation as the developer token: the methods Slack's CLI
 * uses to install, uninstall and delete apps. Fails with the distilled
 * `ConfigError` when the profile did not sign in.
 */
export const withDeveloperToken = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const resolve = yield* SlackAuthCredentials;
    const creds = yield* resolve;
    if (creds.developer === undefined) {
      return yield* new ConfigError({ message: missingDeveloperToken() });
    }
    return yield* effect.pipe(
      Effect.provideService(
        Credentials,
        Effect.succeed(tokenConfig(creds.developer.token, creds.apiBaseUrl)),
      ),
    );
  });

/** Redacted value or empty. */
export const reveal = (value: Redacted.Redacted<string> | string | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

/**
 * The signed-in developer of the profile, or `undefined` when the profile
 * holds only pasted tokens.
 */
export const developer = Effect.gen(function* () {
  const resolve = yield* SlackAuthCredentials;
  const creds = yield* resolve;
  return creds.developer === undefined
    ? undefined
    : { ...creds.developer, apiBaseUrl: creds.apiBaseUrl };
});
