import * as discord from "@distilled.cloud/discord/discord";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { type BotCredentials, sameJson, withBots } from "./internal/Discord.ts";
import type { Providers } from "./Providers.ts";

export interface GuildSettingsProps {
  /** The bot that manages it: a `Discord.Bot`. */
  bot: BotCredentials;
  /** Guild whose settings are managed. Changing it replaces the resource. */
  guildId: string;
  /** Server name, 2-100 characters. */
  name?: string;
  /** Server description (Community guilds). */
  description?: string;
  /** Icon, as a data URI. Sent when it changes from the last deploy. */
  icon?: string;
  /**
   * What members must have before they can talk: `none`; `low`, a verified
   * email; `medium`, registered for 5 minutes; `high`, a member for 10
   * minutes; `veryHigh`, a verified phone number.
   */
  verificationLevel?: VerificationLevel;
  /** Which messages notify members by default: `allMessages` or `onlyMentions`. */
  defaultMessageNotifications?: DefaultMessageNotifications;
  /**
   * Whose messages Discord scans for explicit media: `disabled`,
   * `membersWithoutRoles` or `allMembers`.
   */
  explicitContentFilter?: ExplicitContentFilter;
  /** Voice channel idle members are moved to. */
  afkChannelId?: string;
  /** Seconds of idleness before moving to the AFK channel. */
  afkTimeout?: 60 | 300 | 900 | 1800 | 3600;
  /** Channel for join and boost messages. */
  systemChannelId?: string;
  /**
   * System messages to turn off in the system channel: `join` (welcome
   * messages), `joinReplies` (the sticker reply button on them), `boost`,
   * `setupTips`, `roleSubscriptionPurchase` and
   * `roleSubscriptionPurchaseReplies`. Unlisted kinds are turned on.
   */
  suppressSystemMessages?: SystemMessageKind[];
  /** Rules channel (Community guilds). */
  rulesChannelId?: string;
  /** Channel for Discord's community updates (Community guilds). */
  publicUpdatesChannelId?: string;
  /** Channel for safety alerts (Community guilds). */
  safetyAlertsChannelId?: string;
  /** Locale of a Community guild, e.g. `en-US`. */
  preferredLocale?: string;
  /** Show the boost progress bar. */
  premiumProgressBarEnabled?: boolean;
  /**
   * Guild features to turn on, of the ones a guild can toggle itself
   * (`COMMUNITY`, `DISCOVERABLE`, `INVITES_DISABLED`, `RAID_ALERTS_DISABLED`).
   * Other features the guild already has are kept.
   */
  features?: string[];
}

export type VerificationLevel = "none" | "low" | "medium" | "high" | "veryHigh";
export type DefaultMessageNotifications = "allMessages" | "onlyMentions";
export type ExplicitContentFilter = "disabled" | "membersWithoutRoles" | "allMembers";
export type SystemMessageKind =
  | "join"
  | "boost"
  | "setupTips"
  | "joinReplies"
  | "roleSubscriptionPurchase"
  | "roleSubscriptionPurchaseReplies";

export interface GuildSettingsAttributes {
  /** Guild id. */
  guildId: string;
  /** Server name. */
  name: string;
  /** Features the guild has. */
  features: string[];
  /**
   * The values the managed settings had before the stack first set them.
   * Destroying the resource puts them back.
   */
  initial: Record<string, unknown>;
}

/**
 * The settings of a guild the bot is in: name, verification level, system
 * channels, Community features and the rest of `PATCH /guilds/{id}`.
 *
 * Bots can't create guilds, so this manages one that exists. The bot needs
 * `MANAGE_GUILD`. Only the settings you set are managed; the first deploy
 * records their original values and destroy restores them.
 *
 * ### Configuring a Guild
 * **Example:** Moderation defaults
 * ```typescript
 * yield* Discord.GuildSettings("Settings", {
 *   bot,
 *   guildId,
 *   verificationLevel: "medium",
 *   explicitContentFilter: "allMembers",
 *   defaultMessageNotifications: "onlyMentions",
 *   suppressSystemMessages: ["setupTips"],
 * });
 * ```
 *
 * **Example:** Turn the guild into a Community
 * ```typescript
 * const rules = yield* Discord.Channel("Rules", { bot, guildId, name: "rules" });
 * const updates = yield* Discord.Channel("ModUpdates", { bot, guildId, name: "mod-updates" });
 * yield* Discord.GuildSettings("Community", {
 *   bot,
 *   guildId,
 *   features: ["COMMUNITY"],
 *   verificationLevel: "low",
 *   explicitContentFilter: "allMembers",
 *   rulesChannelId: rules.channelId,
 *   publicUpdatesChannelId: updates.channelId,
 * });
 * ```
 *
 * @resource
 * @product Guild
 */
export interface GuildSettings extends Resource<
  "Discord.GuildSettings",
  GuildSettingsProps,
  GuildSettingsAttributes,
  never,
  Providers
> {}

export const GuildSettings = Resource<GuildSettings>("Discord.GuildSettings");

/** Props key → wire key on `PATCH /guilds/{id}` and the guild object. */
const FIELDS = {
  name: "name",
  description: "description",
  verificationLevel: "verification_level",
  defaultMessageNotifications: "default_message_notifications",
  explicitContentFilter: "explicit_content_filter",
  afkChannelId: "afk_channel_id",
  afkTimeout: "afk_timeout",
  systemChannelId: "system_channel_id",
  suppressSystemMessages: "system_channel_flags",
  rulesChannelId: "rules_channel_id",
  publicUpdatesChannelId: "public_updates_channel_id",
  safetyAlertsChannelId: "safety_alerts_channel_id",
  preferredLocale: "preferred_locale",
  premiumProgressBarEnabled: "premium_progress_bar_enabled",
} as const satisfies Partial<Record<keyof GuildSettingsProps, string>>;

const TOGGLEABLE = ["COMMUNITY", "DISCOVERABLE", "INVITES_DISABLED", "RAID_ALERTS_DISABLED"];

type Guild = discord.GuildWithCountsResponse;

const observedValue = (guild: Guild, wire: string) =>
  (guild as unknown as Record<string, unknown>)[wire] ?? null;

const VERIFICATION_LEVELS: Record<VerificationLevel, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  veryHigh: 4,
};
const DEFAULT_MESSAGE_NOTIFICATIONS: Record<DefaultMessageNotifications, number> = {
  allMessages: 0,
  onlyMentions: 1,
};
const EXPLICIT_CONTENT_FILTERS: Record<ExplicitContentFilter, number> = {
  disabled: 0,
  membersWithoutRoles: 1,
  allMembers: 2,
};
/** `SYSTEM_CHANNEL_FLAGS` bits. */
const SYSTEM_MESSAGE_FLAGS: Record<SystemMessageKind, number> = {
  join: 1 << 0,
  boost: 1 << 1,
  setupTips: 1 << 2,
  joinReplies: 1 << 3,
  roleSubscriptionPurchase: 1 << 4,
  roleSubscriptionPurchaseReplies: 1 << 5,
};

/** Props value → wire value. */
const toWire = (prop: keyof typeof FIELDS, value: unknown): unknown => {
  switch (prop) {
    case "verificationLevel":
      return VERIFICATION_LEVELS[value as VerificationLevel];
    case "defaultMessageNotifications":
      return DEFAULT_MESSAGE_NOTIFICATIONS[value as DefaultMessageNotifications];
    case "explicitContentFilter":
      return EXPLICIT_CONTENT_FILTERS[value as ExplicitContentFilter];
    case "suppressSystemMessages":
      return (value as SystemMessageKind[]).reduce((bits, k) => bits | SYSTEM_MESSAGE_FLAGS[k], 0);
    default:
      return value;
  }
};

/** Wire values the props set. */
const desired = (news: GuildSettingsProps) => {
  const body: Record<string, unknown> = {};
  for (const [prop, wire] of Object.entries(FIELDS)) {
    const value = news[prop as keyof GuildSettingsProps];
    if (value !== undefined) body[wire] = toWire(prop as keyof typeof FIELDS, value);
  }
  return body;
};

const desiredFeatures = (guild: Guild, news: GuildSettingsProps) =>
  news.features === undefined
    ? undefined
    : [...new Set([...guild.features.filter((f) => !TOGGLEABLE.includes(f)), ...news.features])];

const toAttributes = (guild: Guild, initial: Record<string, unknown>): GuildSettingsAttributes => ({
  guildId: guild.id,
  name: guild.name,
  features: [...guild.features],
  initial,
});

const getGuild = (guildId: string) =>
  discord.getGuild({ guild_id: guildId }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const GuildSettingsProvider = () =>
  Provider.succeed(
    GuildSettings,
    withBots(
      {
        stables: ["guildId"],

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news) || olds === undefined) return;
          if (news.guildId !== olds.guildId) return { action: "replace" } as const;
        }),

        // Settings always exist; nothing to own, so a cold read adopts.
        read: Effect.fn(function* ({ olds, output }) {
          const guildId = output?.guildId ?? olds?.guildId;
          if (guildId === undefined) return undefined;
          const guild = yield* getGuild(guildId);
          return guild ? toAttributes(guild, output?.initial ?? {}) : undefined;
        }),

        reconcile: Effect.fn(function* ({ news, olds, output }) {
          // Observe
          const guild = yield* discord.getGuild({ guild_id: news.guildId });

          // Capture the original value of every setting managed for the first time.
          const want = desired(news);
          const initial = { ...output?.initial };
          for (const wire of Object.keys(want)) {
            if (!(wire in initial)) initial[wire] = observedValue(guild, wire);
          }
          const features = desiredFeatures(guild, news);
          if (features !== undefined && !("features" in initial)) {
            initial.features = guild.features.filter((f) => TOGGLEABLE.includes(f));
          }

          // Sync the delta.
          const patch: Record<string, unknown> = {};
          for (const [wire, value] of Object.entries(want)) {
            if (!sameJson(observedValue(guild, wire), value)) patch[wire] = value;
          }
          if (
            features !== undefined &&
            !sameJson([...guild.features].sort(), [...features].sort())
          ) {
            patch.features = features;
          }
          if (news.icon !== undefined && news.icon !== olds?.icon) patch.icon = news.icon;
          if (Object.keys(patch).length === 0) return toAttributes(guild, initial);
          const updated = yield* discord.updateGuild({
            guild_id: news.guildId,
            ...(patch as Omit<discord.UpdateGuildRequest, "guild_id">),
          });
          return toAttributes({ ...guild, ...updated }, initial);
        }),

        // Restore what the stack changed.
        delete: Effect.fn(function* ({ output }) {
          const guild = yield* getGuild(output.guildId);
          if (guild === undefined || Object.keys(output.initial).length === 0) return;
          const { features: initialFeatures, ...rest } = output.initial;
          const patch: Record<string, unknown> = { ...rest };
          if (Array.isArray(initialFeatures)) {
            patch.features = [
              ...guild.features.filter((f) => !TOGGLEABLE.includes(f)),
              ...(initialFeatures as string[]),
            ];
          }
          yield* discord
            .updateGuild({
              guild_id: output.guildId,
              ...(patch as Omit<discord.UpdateGuildRequest, "guild_id">),
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }),
      },
      (props: GuildSettingsProps) => props.bot,
    ),
  );
