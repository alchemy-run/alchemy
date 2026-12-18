import * as Discord from "@alchemy.run/discord";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/** The bot, from its token (see README). */
export const DiscordBot = Discord.Bot("DiscordBot", {
  token: Config.Redacted("DISCORD_BOT_TOKEN"),
});

/** The server the bot was invited to (see README). */
export const Guild = Effect.gen(function* () {
  const bot = yield* DiscordBot;
  return yield* Discord.Guild("Community", { bot, name: "alchemy-test" });
});

export const Category = Effect.gen(function* () {
  const bot = yield* DiscordBot;
  const guild = yield* Guild;
  return yield* Discord.Channel("Bot", {
    bot,
    guildId: guild.guildId,
    name: "Bot",
    type: "category",
  });
});

export const Announcements = Effect.gen(function* () {
  const bot = yield* DiscordBot;
  const guild = yield* Guild;
  const category = yield* Category;
  return yield* Discord.Channel("Announcements", {
    bot,
    guildId: guild.guildId,
    name: "announcements",
    parentId: category.channelId,
    permissionOverwrites: [
      { id: guild.everyoneRoleId, type: "role", deny: Discord.Permissions.SendMessages },
    ],
  });
});

export const Deploys = Effect.gen(function* () {
  const bot = yield* DiscordBot;
  const guild = yield* Guild;
  const category = yield* Category;
  return yield* Discord.Channel("Deploys", {
    bot,
    guildId: guild.guildId,
    name: "deploys",
    parentId: category.channelId,
  });
});

export const DeployHook = Effect.gen(function* () {
  const bot = yield* DiscordBot;
  const deploys = yield* Deploys;
  return yield* Discord.Webhook("DeployHook", {
    bot,
    channelId: deploys.channelId,
    name: "Deploys",
  });
});
