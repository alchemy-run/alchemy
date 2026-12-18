import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/discord/Credentials";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/discord/Credentials";

/**
 * The bot token Discord resources deploy with, as a `Credentials` layer.
 * Provide it to `Discord.providers()`: a stack deploys as one bot, and a
 * different token per stage is a different `Config` value.
 *
 * Pass a `Config` to read the token when the first Discord call needs it (a
 * missing value fails that call, not the stack's start), or a literal token
 * in scripts and tests that already hold it.
 *
 * @example
 * ```typescript
 * providers: Discord.providers().pipe(
 *   Layer.provide(Discord.botToken(Config.Redacted("DISCORD_BOT_TOKEN"))),
 * ),
 * ```
 */
export const botToken = (
  token: string | Redacted.Redacted<string> | Config.Config<Redacted.Redacted<string>>,
  options?: { readonly apiBaseUrl?: string },
) =>
  Layer.succeed(
    Credentials,
    (typeof token === "string"
      ? Effect.succeed(Redacted.make(token))
      : Redacted.isRedacted(token)
        ? Effect.succeed(token)
        : token
    ).pipe(
      Effect.map((value) => ({
        token: value,
        tokenType: "Bot" as const,
        apiBaseUrl: options?.apiBaseUrl ?? DEFAULT_API_BASE_URL,
      })),
      // distilled's `Credentials` has no error channel: a missing token dies
      // with the Config error, which names the variable.
      Effect.orDie,
    ),
  );
