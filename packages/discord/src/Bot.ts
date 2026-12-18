import * as discord from "@distilled.cloud/discord/discord";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { DEFAULT_API_BASE_URL } from "./Credentials.ts";
import { withBots } from "./internal/Discord.ts";
import type { Providers } from "./Providers.ts";

export interface BotProps {
  /**
   * The bot's token (Developer Portal → your application → Bot → Reset
   * Token). Every resource and binding given this bot calls Discord with it.
   * Pass a `Config` (`Config.Redacted("DISCORD_BOT_TOKEN")`) to read it from
   * the environment. A new token updates every host the bot's bindings run on.
   */
  token: Redacted.Redacted<string>;
  /**
   * Discord API base URL, for a proxy in front of Discord.
   * @default "https://discord.com/api/v10"
   */
  apiBaseUrl?: string;
  /**
   * Bot username, 2-32 characters, without "discord" or "clyde". Discord
   * allows two username changes per hour.
   */
  username?: string;
  /** Avatar, as a data URI. Sent when it changes from the last deploy. */
  avatar?: string;
  /** Profile banner, as a data URI. Sent when it changes from the last deploy. */
  banner?: string;
}

export interface BotAttributes {
  /** The bot's token. */
  token: Redacted.Redacted<string>;
  /** Discord API base URL the bot calls. */
  apiBaseUrl: string;
  /** The bot's application id (also the OAuth2 client id). */
  applicationId: string;
  /** Hex Ed25519 public key that signs the application's interactions and events. */
  publicKey: string;
  /** The bot user's id. */
  userId: string;
  /** Current username. */
  username: string;
  /** Avatar hash, if set. */
  avatarHash: string | undefined;
  /** `<@userId>`, the mention syntax for the bot. */
  mention: string;
  /** Link that installs the bot into a server with its default permissions. */
  installUrl: string;
  /** The username before the stack managed it; destroy restores it. */
  initialUsername: string;
}

/**
 * A Discord bot: its token, and its profile (username, avatar, banner).
 *
 * Every Discord resource and binding takes a `bot`, and calls Discord with
 * that bot's token. There are no ambient Discord credentials, so one stack can
 * manage several bots, and each stage can use its own. The Developer Portal
 * creates the bot and its token; this resource takes the token and manages
 * the profile. Setting `username` records the original one on the first
 * deploy, and destroy restores it; a Bot without `username` leaves the name
 * alone, so several stacks can declare the same bot. Discord limits username changes to two per hour; past that,
 * deploy and destroy fail with `UsernameRateLimited`, and the next one after
 * the window converges.
 *
 * ### Declaring a Bot
 * **Example:** Token from the environment
 * ```typescript
 * const bot = yield* Discord.Bot("Bot", {
 *   token: Config.Redacted("DISCORD_BOT_TOKEN"),
 * });
 * yield* Discord.Role("Moderator", { bot, guildId, name: "Moderator" });
 * ```
 *
 * **Example:** Two bots in one stack
 * ```typescript
 * const support = yield* Discord.Bot("Support", { token: Config.Redacted("SUPPORT_BOT_TOKEN") });
 * const alerts = yield* Discord.Bot("Alerts", { token: Config.Redacted("ALERTS_BOT_TOKEN") });
 * ```
 *
 * **Example:** Name and avatar
 * ```typescript
 * const fs = yield* FileSystem.FileSystem;
 * const png = yield* fs.readFile("./assets/bot.png");
 * const bot = yield* Discord.Bot("Bot", {
 *   token: Config.Redacted("DISCORD_BOT_TOKEN"),
 *   username: "deploy-bot",
 *   avatar: `data:image/png;base64,${Buffer.from(png).toString("base64")}`,
 * });
 * ```
 *
 * @resource
 * @product Application
 */
export interface Bot extends Resource<"Discord.Bot", BotProps, BotAttributes, never, Providers> {}

export const Bot = Resource<Bot>("Discord.Bot");

const toAttributes = (
  props: Pick<BotProps, "token" | "apiBaseUrl">,
  app: discord.PrivateApplicationResponse,
  user: discord.UserPIIResponse,
  initialUsername: string,
): BotAttributes => ({
  token: props.token,
  apiBaseUrl: props.apiBaseUrl ?? DEFAULT_API_BASE_URL,
  applicationId: app.id,
  publicKey: app.verify_key,
  userId: user.id,
  username: user.username,
  avatarHash: user.avatar ?? undefined,
  mention: `<@${user.id}>`,
  installUrl: `https://discord.com/oauth2/authorize?client_id=${app.id}`,
  initialUsername,
});

export const BotProvider = () =>
  Provider.succeed(
    Bot,
    withBots(
      {
        stables: ["applicationId", "userId", "publicKey", "installUrl"],

        read: Effect.fn(function* ({ olds, output }) {
          const app = yield* discord.getMyApplication({});
          const user = yield* discord.getMyUser({});
          return toAttributes(olds, app, user, output?.initialUsername ?? user.username);
        }),

        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const app = yield* discord.getMyApplication({});
          const user = yield* discord.getMyUser({});
          const initialUsername = output?.initialUsername ?? user.username;
          const username = news.username ?? user.username;
          const avatar = news.avatar !== undefined && news.avatar !== olds?.avatar;
          const banner = news.banner !== undefined && news.banner !== olds?.banner;
          if (username === user.username && !avatar && !banner) {
            return toAttributes(news, app, user, initialUsername);
          }
          const updated = yield* discord.updateMyUser({
            username,
            ...(avatar ? { avatar: news.avatar } : {}),
            ...(banner ? { banner: news.banner } : {}),
          });
          return toAttributes(news, app, updated, initialUsername);
        }),

        delete: Effect.fn(function* ({ olds, output }) {
          // Only a Bot that sets the username manages it: several Bot
          // declarations can share one bot, and only one names it.
          if (olds.username === undefined) return;
          const user = yield* discord.getMyUser({});
          if (user.username !== output.initialUsername) {
            yield* discord.updateMyUser({ username: output.initialUsername });
          }
        }),
      },
      (props: BotProps) => ({ token: props.token, apiBaseUrl: props.apiBaseUrl }),
    ),
  );
