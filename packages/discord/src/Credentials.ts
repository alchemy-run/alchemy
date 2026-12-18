import { Credentials, DEFAULT_API_BASE_URL } from "@distilled.cloud/discord/Credentials";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
} from "@distilled.cloud/discord/Credentials";

/**
 * Build a `Credentials` layer from a literal bot token. Useful in scripts and
 * tests that already hold the token.
 */
export const fromBotToken = (
  token: string | Redacted.Redacted<string>,
  options?: { readonly apiBaseUrl?: string },
) =>
  Layer.succeed(
    Credentials,
    Effect.succeed({
      token: typeof token === "string" ? Redacted.make(token) : token,
      tokenType: "Bot" as const,
      apiBaseUrl: options?.apiBaseUrl ?? DEFAULT_API_BASE_URL,
    }),
  );
