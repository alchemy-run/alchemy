import * as Discord from "@alchemy.run/discord";
import { expect } from "@alchemy.run/test";
import * as discord from "@distilled.cloud/discord/discord";
import { Retry as DiscordRetry } from "@distilled.cloud/discord/Retry";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

/**
 * The suites' bot token: `DISCORD_BOT_TOKEN` (a `.env` file next to the
 * suites, or the CI environment). Discord has no ambient credentials; every
 * resource takes the bot this token belongs to.
 */
export const botToken = Config.Redacted("DISCORD_BOT_TOKEN");

/** The suites' bot, declared in each deployed program. */
export const TestBot = Discord.Bot("TestBot", { token: botToken });

/** Deploy `f`'s resources with the suites' bot. */
export const withBot = <A, E, R>(f: (bot: Discord.Bot) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(TestBot, f);

/**
 * Run distilled Discord calls with the suites' bot token, outside a provider
 * (out-of-band setup and verification).
 */
const credentials = Layer.mergeAll(
  Layer.unwrap(
    Effect.gen(function* () {
      return Discord.fromBotToken(yield* botToken);
    }),
  ),
  FetchHttpClient.layer,
  // Wait out Discord's 429s like the providers do; suites share one bot's buckets.
  Layer.succeed(DiscordRetry, DeployRetry.policy),
);

export const dc = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(credentials));

export class TestGuildMissing extends Data.TaggedError("TestGuildMissing")<{
  readonly message: string;
}> {}

/**
 * The guild the Discord suites deploy into: the bot's guild named
 * `DISCORD_TEST_GUILD` (default `alchemy-test`).
 *
 * The suites give the bot Administrator and rewrite its application (global
 * commands, description, interactions endpoint), so the testing bot must be a
 * dedicated application that is in the test guild and nowhere else. Any other
 * guild fails every suite before it deploys anything. Create a server named
 * `alchemy-test` and invite the testing bot with Administrator
 * (`https://discord.com/oauth2/authorize?client_id=<app id>&scope=bot+applications.commands&permissions=8`).
 */
const findTestGuild = Effect.gen(function* () {
  const name = yield* Config.String("DISCORD_TEST_GUILD").pipe(Config.withDefault("alchemy-test"));
  const guilds = (yield* dc(discord.listMyGuilds({ limit: 200 }))) ?? [];
  const others = guilds.filter((g) => g.name !== name);
  if (others.length > 0) {
    return yield* new TestGuildMissing({
      message: `The Discord testing bot is also in ${others.map((g) => `'${g.name}'`).join(", ")}. The suites rewrite the bot's application and act as Administrator, so use a dedicated application whose bot is only in '${name}'.`,
    });
  }
  const guild = guilds[0];
  if (guild === undefined) {
    return yield* new TestGuildMissing({
      message: `The Discord testing bot is in no guild. Invite it to a test server named '${name}' (Administrator).`,
    });
  }
  return guild.id;
});

// One lookup per run: every suite asks, and they share one rate-limit bucket.
// A failed lookup is not cached, so the next suite asks again.
let cachedGuildId: string | undefined;
export const testGuildId = Effect.suspend(() =>
  cachedGuildId !== undefined
    ? Effect.succeed(cachedGuildId)
    : findTestGuild.pipe(Effect.tap((id) => Effect.sync(() => (cachedGuildId = id)))),
);

/** The testing bot's application id. */
export const testApplicationId = Effect.gen(function* () {
  yield* testGuildId;
  return (yield* dc(discord.getMyApplication({}))).id;
});

/** The testing bot's user id. */
export const testBotUserId = Effect.gen(function* () {
  yield* testGuildId;
  return (yield* dc(discord.getMyUser({}))).id;
});

class StillThere extends Data.TaggedError("StillThere")<{}> {}

/**
 * Poll `exists` (a distilled get mapped to `true`, with its typed `NotFound`
 * caught as `false`) until it reports `false`, bounded. Discord deletes
 * synchronously; the retry only covers edge caching.
 */
export const expectGone = <E, R>(exists: Effect.Effect<boolean, E, R>) =>
  exists.pipe(
    Effect.flatMap((there) => (there ? Effect.fail(new StillThere()) : Effect.void)),
    Effect.retry({
      while: (e) => Predicate.isTagged(e, "StillThere"),
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
  );

/** Tags every Discord live test carries. */
export const tags = (resource: string) => [
  "provider:discord",
  `provider:discord:${resource}`,
  "live",
];
