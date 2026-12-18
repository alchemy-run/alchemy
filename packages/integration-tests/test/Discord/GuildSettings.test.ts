import * as Discord from "@alchemy.run/discord";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as discord from "@distilled.cloud/discord/discord";
import * as Effect from "effect/Effect";
import { dc, tags, testGuildId, withBot } from "./helpers.ts";

const { test } = Test.make({ providers: Discord.providers() });

test.provider(
  "set guild settings and restore them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const guildId = yield* testGuildId;
      const guild = dc(discord.getGuild({ guild_id: guildId }));
      const before = yield* guild;
      const target = before.default_message_notifications === 1 ? "allMessages" : "onlyMentions";
      const targetWire = target === "onlyMentions" ? 1 : 0;
      // SUPPRESS_GUILD_REMINDER_NOTIFICATIONS (1 << 2) flips; the rest stay as found.
      const flags = before.system_channel_flags ?? 0;
      const suppress = (
        [
          ["join", 1 << 0],
          ["boost", 1 << 1],
          ["joinReplies", 1 << 3],
          ["roleSubscriptionPurchase", 1 << 4],
          ["roleSubscriptionPurchaseReplies", 1 << 5],
        ] as const
      )
        .filter(([, bit]) => (flags & bit) !== 0)
        .map(([kind]) => kind);
      const tipsOff = (flags & (1 << 2)) === 0;
      const suppressSystemMessages = tipsOff ? [...suppress, "setupTips" as const] : suppress;
      const afk = before.afk_timeout === 300 ? 900 : 300;

      yield* stack.deploy(
        withBot((bot) =>
          Discord.GuildSettings("Settings", {
            bot,
            guildId,
            defaultMessageNotifications: target,
            afkTimeout: afk,
            verificationLevel: "low",
            suppressSystemMessages,
          }),
        ),
      );
      const during = yield* guild;
      expect(during.default_message_notifications).toBe(targetWire);
      expect(during.verification_level).toBe(1);
      expect(((during.system_channel_flags ?? 0) & (1 << 2)) !== 0).toBe(tipsOff);
      expect(during.afk_timeout).toBe(afk);

      yield* stack.destroy();
      const after = yield* guild;
      expect(after.default_message_notifications).toBe(before.default_message_notifications);
      expect(after.afk_timeout).toBe(before.afk_timeout);
      expect(after.verification_level).toBe(before.verification_level);
      expect(after.system_channel_flags ?? 0).toBe(flags);
    }),
  { tags: tags("guild-settings"), timeout: 120_000, exclusive: "discord:guild-settings" },
);
