import * as Discord from "@alchemy.run/discord";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as discord from "@distilled.cloud/discord/discord";
import * as Effect from "effect/Effect";
import { dc, tags, testGuildId, withBot } from "./helpers.ts";

const { test } = Test.make({ providers: Discord.providers() });

test.provider(
  "set the application's description and tags, restore on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* testGuildId;
      yield* stack.destroy();
      const app = dc(discord.getMyApplication({}));
      const before = yield* app;

      const out = yield* stack.deploy(
        withBot((bot) =>
          Discord.Application("App", {
            bot,
            description: `alchemy ${stack.stage}`,
            tags: ["alchemy", "test"],
            // the suites read messages and members; keep both, drop presence
            privilegedIntents: ["guildMembers", "messageContent"],
          }),
        ),
      );
      expect(out.applicationId).toBe(before.id);
      expect(out.publicKey).toMatch(/^[0-9a-f]{64}$/);
      const during = yield* app;
      expect(during.description).toBe(`alchemy ${stack.stage}`);
      // Discord stores tags as a set; their order comes back arbitrary.
      expect([...(during.tags ?? [])].sort()).toEqual(["alchemy", "test"]);
      const intents = Number(during.flags ?? 0);
      expect(intents & (1 << 15)).not.toBe(0);
      expect(intents & (1 << 19)).not.toBe(0);
      expect(intents & (1 << 13)).toBe(0);

      yield* stack.destroy();
      const after = yield* app;
      expect(after.description).toBe(before.description);
      expect([...(after.tags ?? [])].sort()).toEqual([...(before.tags ?? [])].sort());
      const mask = (1 << 13) | (1 << 15) | (1 << 19);
      expect(Number(after.flags ?? 0) & mask).toBe(Number(before.flags ?? 0) & mask);
    }),
  { tags: tags("application"), timeout: 120_000, exclusive: "discord:application" },
);
