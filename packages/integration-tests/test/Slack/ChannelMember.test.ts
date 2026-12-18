import * as Slack from "@alchemy.run/slack";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { aHuman, asBot, SHARED_BOT_LOCK, SharedBot } from "./helpers.ts";

const { test, beforeAll, deploy } = Test.make({ providers: Slack.providers() });

const bot = beforeAll(deploy(SharedBot), { timeout: 180_000, exclusive: SHARED_BOT_LOCK });

const members = (token: Redacted.Redacted<string>, channelId: string) =>
  Conversations.conversationsMembers({ channel: channelId, limit: 200 }).pipe(
    Effect.map((r) => [...r.members]),
    asBot(token),
  );

test.provider(
  "invites a member on deploy and removes them on destroy",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();
      const user = yield* aHuman.pipe(asBot(token));

      const { channel } = yield* stack.deploy(
        Effect.gen(function* () {
          const channel = yield* Slack.Channel("Members", { app });
          yield* Slack.ChannelMember("Member", {
            app,
            channelId: channel.channelId,
            userId: user,
          });
          return { channel };
        }),
      );
      expect(yield* members(token, channel.channelId)).toContain(user);

      // Dropping the membership kicks the user; the channel stays.
      yield* stack.deploy(Slack.Channel("Members", { app }));
      expect(yield* members(token, channel.channelId)).not.toContain(user);

      yield* stack.destroy();
    }),
  { tags: ["provider:slack", "provider:slack:channel-member", "live"], timeout: 120_000 },
);
