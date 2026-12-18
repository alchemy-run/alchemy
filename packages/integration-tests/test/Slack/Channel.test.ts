import * as Slack from "@alchemy.run/slack";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { asBot, TestBot } from "./helpers.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers: Slack.providers() });

const tags = ["provider:slack", "provider:slack:channel", "live"];

// The suite's bot, and a channel no test stack manages (the lookup target).
const Bot = Alchemy.Stack(
  "SlackChannelBot",
  { providers: Slack.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const app = yield* TestBot([
      "channels:manage",
      "channels:read",
      "groups:write",
      "groups:read",
      "bookmarks:write",
      "bookmarks:read",
    ]);
    const standing = yield* Slack.Channel("Standing", { app });
    return {
      token: app.botToken.as<Redacted.Redacted<string>>(),
      standing: { channelId: standing.channelId.as<string>(), name: standing.name.as<string>() },
    };
  }),
);
const bot = beforeAll(deploy(Bot), { timeout: 120_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Bot), { timeout: 120_000 });

/** A fixed channel name: the same on every run of a test, per user and worktree. */
const fixedName = (stage: string, suffix: string) =>
  `alchemy-${stage}-${suffix}`.toLowerCase().replaceAll(/[^a-z0-9_-]/g, "-");

const info = (token: Redacted.Redacted<string>, channelId: string) =>
  Conversations.conversationsInfo({ channel: channelId }).pipe(
    Effect.map((r) => r.channel),
    asBot(token),
  );

test.provider(
  "create, update topic and purpose, rename, then archive on destroy",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Slack.Channel("Alerts", { app, topic: "first topic", purpose: "first purpose" }),
      );
      expect(created.channelId).toMatch(/^C/);
      expect(created.isPrivate).toBe(false);
      let observed = yield* info(token, created.channelId);
      expect(observed.name).toBe(created.name);
      expect(observed.topic?.value).toBe("first topic");
      expect(observed.purpose?.value).toBe("first purpose");
      expect(observed.is_member).toBe(true);

      // A deterministic explicit name per user/worktree: renames in place.
      const name = fixedName(stack.stage, "pager");
      const updated = yield* stack.deploy(
        Slack.Channel("Alerts", { app, name, topic: "second topic", purpose: "second purpose" }),
      );
      expect(updated.channelId).toBe(created.channelId);
      observed = yield* info(token, created.channelId);
      expect(observed.name).toBe(name);
      expect(observed.topic?.value).toBe("second topic");
      expect(observed.purpose?.value).toBe("second purpose");

      // Unchanged props plan no update.
      const plan = yield* stack.plan(
        Slack.Channel("Alerts", { app, name, topic: "second topic", purpose: "second purpose" }),
      );
      expect(plan.resources.Alerts?.action).toEqual("noop");

      yield* stack.destroy();
      observed = yield* info(token, created.channelId);
      expect(observed.is_archived).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "destroy frees a fixed name, so the next deploy creates a new channel with it",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();
      const name = fixedName(stack.stage, "freed");

      const first = yield* stack.deploy(Slack.Channel("Reuse", { app, name }));
      expect(first.name).toBe(name);
      yield* stack.destroy();
      // Archived, and parked under a name that says so.
      let old = yield* info(token, first.channelId);
      expect(old.is_archived).toBe(true);
      expect(old.name).toBe(`${name}-archived-${first.channelId.toLowerCase()}`);

      const second = yield* stack.deploy(Slack.Channel("Reuse", { app, name }));
      expect(second.channelId).not.toBe(first.channelId);
      expect((yield* info(token, second.channelId)).name).toBe(name);

      yield* stack.destroy();
      old = yield* info(token, second.channelId);
      expect(old.is_archived).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "changing isPrivate replaces the channel",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();

      const open = yield* stack.deploy(Slack.Channel("Secret", { app, isPrivate: false }));
      const closed = yield* stack.deploy(Slack.Channel("Secret", { app, isPrivate: true }));
      expect(closed.channelId).not.toBe(open.channelId);
      expect(closed.isPrivate).toBe(true);
      expect((yield* info(token, closed.channelId)).is_private).toBe(true);
      // The replaced public channel was archived.
      expect((yield* info(token, open.channelId)).is_archived).toBe(true);

      yield* stack.destroy();
      expect((yield* info(token, closed.channelId)).is_archived).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "lookup resolves a channel this stack does not manage, by name and by ID",
  (stack) =>
    Effect.gen(function* () {
      const { token, standing: channel } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const byName = yield* Slack.Bookmark("ByName", {
          app,
          channelId: Slack.Channel.lookup({ name: channel.name, app }).channelId,
          title: "by name",
          link: "https://alchemy.run",
        });
        const byId = yield* Slack.Bookmark("ById", {
          app,
          channelId: Slack.Channel.lookup({ channelId: channel.channelId, app }).channelId,
          title: "by id",
          link: "https://alchemy.run/docs",
        });
        return { byName, byId };
      });
      const { byName, byId } = yield* stack.deploy(program);
      expect(byName.channelId).toBe(channel.channelId);
      expect(byId.channelId).toBe(channel.channelId);

      // A lookup re-resolves to the same channel.
      const plan = yield* stack.plan(program);
      expect(plan.resources.ByName?.action).toEqual("noop");

      yield* stack.destroy();
      // The looked-up channel is untouched by the stack that only read it.
      expect((yield* info(token, channel.channelId)).is_archived).toBe(false);
    }),
  { tags, timeout: 120_000 },
);
