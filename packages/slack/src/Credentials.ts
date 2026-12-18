import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/slack/Credentials";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

export { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/slack/Credentials";

/**
 * Slack has no account-wide credential for Alchemy to hold, so there is no
 * Slack profile. Every call runs as an app: a channel or binding as the bot
 * of its `app`, and `Slack.App` itself as a **service token**, the token of
 * the person who owns the apps.
 */

/** Name of the setting {@link App} reads its service token from. */
export const SLACK_SERVICE_TOKEN = "SLACK_SERVICE_TOKEN";

/** Name of the setting that overrides the Web API base URL (a proxy or mock). */
export const SLACK_API_URL = "SLACK_API_URL";

/** `Slack.App` has no service token: no Layer provides one and the setting is unset. */
export class MissingServiceToken extends Data.TaggedError("Slack.MissingServiceToken")<{
  readonly message: string;
}> {}

/**
 * The token `Slack.App` creates, installs and deletes apps with: a Slack
 * service token, acting as the person who owns the apps. It is read when an
 * app is reconciled, so a stack that only looks apps up needs none.
 *
 * {@link providers} reads it from the `SLACK_SERVICE_TOKEN` setting unless a
 * Layer provides another: {@link serviceToken} or {@link serviceTokenFromConfig}.
 */
export class ServiceToken extends Context.Service<
  ServiceToken,
  Effect.Effect<Redacted.Redacted<string>, MissingServiceToken>
>()("Slack.ServiceToken") {}

/** A distilled `Credentials` config for one token. */
export const tokenConfig = (token: Redacted.Redacted<string>, apiBaseUrl: string) => ({
  token,
  apiBaseUrl,
});

/** The Web API base URL: `SLACK_API_URL`, or Slack's own. */
export const apiBaseUrl = Config.String(SLACK_API_URL).pipe(
  Config.option,
  Effect.map((value) => Option.getOrUndefined(value) || DEFAULT_API_BASE_URL),
  Effect.orElseSucceed(() => DEFAULT_API_BASE_URL),
);

/**
 * Provide the service token `Slack.App` manages apps with.
 *
 * ```typescript
 * Slack.providers().pipe(Layer.provide(Slack.serviceToken(token)))
 * ```
 */
export const serviceToken = (token: Redacted.Redacted<string>) =>
  Layer.succeed(ServiceToken, Effect.succeed(token));

/**
 * Read the service token from a setting, `SLACK_SERVICE_TOKEN` unless another
 * is named. This is what {@link providers} uses when no Layer provides one.
 */
export const serviceTokenFromConfig = (name: string = SLACK_SERVICE_TOKEN) =>
  Layer.succeed(
    ServiceToken,
    Config.Redacted(name).pipe(
      Config.option,
      Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
      Effect.flatMap((found) =>
        Option.isSome(found) && Redacted.value(found.value) !== ""
          ? Effect.succeed(found.value)
          : Effect.fail(
              new MissingServiceToken({
                message: `Slack.App needs a service token to create and install apps. Run \`slack auth token\` (Slack's CLI) and set ${name}, or provide \`Slack.serviceToken(token)\` to \`Slack.providers()\`.`,
              }),
            ),
      ),
    ),
  );

/**
 * The service token {@link providers} use: a `ServiceToken` provided from
 * outside wins, otherwise {@link serviceTokenFromConfig}.
 */
export const providedOrDefaultServiceToken = () =>
  // A fresh layer per call: layers are memoized by identity, so a shared
  // instance built once with nothing provided would shadow a provided one.
  ServiceToken.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided)
        ? Layer.succeed(ServiceToken, provided.value)
        : serviceTokenFromConfig(),
    ),
    Layer.unwrap,
  );

/**
 * Run Slack calls as the service token: the App Manifest API and the methods
 * that install, uninstall and delete apps.
 */
export const withServiceToken = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const config = tokenConfig(yield* yield* ServiceToken, yield* apiBaseUrl);
    return yield* effect.pipe(Effect.provideService(Credentials, Effect.succeed(config)));
  });

/**
 * The `Credentials` every Slack operation requires, with no token: a call
 * that reaches Slack without acting as an app is a bug, and Slack rejects it.
 * Resources replace it with their app's token per call.
 */
export const noCredentials = () =>
  Layer.effect(
    Credentials,
    Effect.map(apiBaseUrl, (url) => Effect.succeed(tokenConfig(Redacted.make(""), url))),
  );
