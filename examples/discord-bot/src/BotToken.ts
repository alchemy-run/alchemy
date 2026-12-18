import * as Discord from "@alchemy.run/discord";
import * as Config from "effect/Config";

/** The bot the stack deploys as. */
export const BotToken = Discord.botToken(Config.Redacted("DISCORD_BOT_TOKEN"));
