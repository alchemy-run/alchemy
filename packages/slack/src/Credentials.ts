import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/slack/Credentials";
import * as Config from "effect/Config";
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

/** `Slack.App` has no service token: none was passed and the setting is unset. */
export class MissingServiceToken extends Data.TaggedError("Slack.MissingServiceToken")<{
  readonly message: string;
}> {}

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
 * The service token `Slack.App` manages apps with: the one passed, or the
 * `SLACK_SERVICE_TOKEN` setting.
 */
export const serviceToken = (token: Redacted.Redacted<string> | undefined) =>
  token !== undefined
    ? Effect.succeed(token)
    : Config.Redacted(SLACK_SERVICE_TOKEN).pipe(
        Config.option,
        Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
        Effect.flatMap((found) =>
          Option.isSome(found) && Redacted.value(found.value) !== ""
            ? Effect.succeed(found.value)
            : Effect.fail(
                new MissingServiceToken({
                  message: `Slack.App needs a service token to create and install apps. Run \`slack auth token\` (Slack's CLI) and set ${SLACK_SERVICE_TOKEN}, or pass \`serviceToken\`.`,
                }),
              ),
        ),
      );

/**
 * Run Slack calls as a service token: the App Manifest API and the methods
 * that install, uninstall and delete apps.
 */
export const withServiceToken =
  (token?: Redacted.Redacted<string>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const config = tokenConfig(yield* serviceToken(token), yield* apiBaseUrl);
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
