import * as Discord from "@alchemy.run/discord";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as discord from "@distilled.cloud/discord/discord";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { PNG_32, pngDataUri } from "./fixtures.ts";
import { botToken, dc, tags, testGuildId } from "./helpers.ts";

const { test } = Test.make({ providers: Discord.providers() });

const me = dc(discord.getMyUser({}));

test.provider(
  "set the bot's avatar without touching its username",
  (stack) =>
    Effect.gen(function* () {
      yield* testGuildId;
      yield* stack.destroy();
      const before = yield* me;

      const bot = yield* stack.deploy(
        Discord.Bot("Avatar", { token: botToken, avatar: pngDataUri(PNG_32) }),
      );
      expect(bot.userId).toBe(before.id);
      const app = yield* dc(discord.getMyApplication({}));
      expect(bot.applicationId).toBe(app.id);
      expect(bot.publicKey).toBe(app.verify_key);
      expect(bot.installUrl).toBe(`https://discord.com/oauth2/authorize?client_id=${app.id}`);
      const during = yield* me;
      expect(during.avatar).not.toBeNull();
      // No username in the props: the rate-limited username is left alone.
      expect(during.username).toBe(before.username);

      yield* stack.destroy();
      expect((yield* me).username).toBe(before.username);
    }),
  { tags: tags("bot"), timeout: 120_000, exclusive: "discord:application" },
);

// Discord allows two username changes per hour, and this test makes two (set,
// restore). A rerun inside the hour meets the limit, which the provider
// surfaces as the typed `UsernameRateLimited`; the test accepts that outcome
// and the next run after the window restores the name.
test.provider(
  "set the bot's username and avatar, restore the username on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* testGuildId;
      const rateLimited = (exit: { readonly _tag: string; readonly failure?: unknown }) =>
        exit._tag === "Failure" && JSON.stringify(exit.failure).includes("UsernameRateLimited");

      const cleared = yield* Effect.result(stack.destroy());
      if (rateLimited(cleared)) return;
      expect(cleared._tag).toBe("Success");
      const before = yield* me;

      const deployed = yield* Effect.result(
        stack.deploy(
          Discord.Bot("Bot", {
            token: botToken,
            username: "alchemy-test-bot",
            avatar: pngDataUri(PNG_32),
          }),
        ),
      );
      if (rateLimited(deployed)) return;
      expect(deployed._tag).toBe("Success");
      const during = yield* me;
      expect(during.username).toBe("alchemy-test-bot");
      expect(during.avatar).not.toBeNull();

      const destroyed = yield* Effect.result(stack.destroy());
      if (rateLimited(destroyed)) return;
      expect(destroyed._tag).toBe("Success");
      expect((yield* me).username).toBe(before.username);
    }),
  { tags: tags("bot"), timeout: 120_000, exclusive: "discord:application" },
);

test.provider(
  "a token Discord doesn't accept fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(Discord.Bot("Wrong", { token: Redacted.make("not-a-real-token") }))
        .pipe(Effect.flip);
      expect(JSON.stringify(error)).toContain("Unauthorized");
      yield* stack.destroy();
    }),
  { tags: tags("bot"), timeout: 60_000 },
);
