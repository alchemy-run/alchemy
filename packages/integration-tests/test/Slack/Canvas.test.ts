import * as Slack from "@alchemy.run/slack";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Canvases from "@distilled.cloud/slack/canvases";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import { asBot, SHARED_BOT_LOCK, SharedBot } from "./helpers.ts";

const { test, beforeAll, deploy } = Test.make({ providers: Slack.providers() });

const bot = beforeAll(deploy(SharedBot), { timeout: 180_000, exclusive: SHARED_BOT_LOCK });

const markdownOf = (token: Redacted.Redacted<string>, canvasId: string) =>
  Canvases.getContent({ canvas_id: canvasId, content_type: "markdown" }).pipe(
    Effect.map((r) => r.content),
    Effect.catchTag("CanvasNotFound", () => Effect.undefined),
    asBot(token),
  );

test.provider(
  "Canvas: create in a channel, rewrite the content, delete on destroy",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();
      const program = (markdown: string) =>
        Effect.gen(function* () {
          const channel = yield* Slack.Channel("HandbookChannel", { app });
          return yield* Slack.Canvas("Handbook", {
            app,
            title: "Handbook",
            channelId: channel.channelId,
            markdown,
          });
        });

      const created = yield* stack.deploy(program("# Paging\n\nfirst version"));
      expect(created.canvasId).toMatch(/^F/);
      expect(yield* markdownOf(token, created.canvasId)).toContain("first version");

      const updated = yield* stack.deploy(program("# Paging\n\nsecond version"));
      expect(updated.canvasId).toBe(created.canvasId);
      const content = yield* markdownOf(token, created.canvasId);
      expect(content).toContain("second version");
      expect(content).not.toContain("first version");

      yield* stack.destroy();
      expect(yield* markdownOf(token, created.canvasId)).toBeUndefined();
    }),
  { tags: ["provider:slack", "provider:slack:canvas", "live"], timeout: 120_000 },
);

test.provider(
  "ChannelCanvas: the channel's own canvas, rewritten and deleted",
  (stack) =>
    Effect.gen(function* () {
      const { token } = yield* bot;
      const app = Slack.App.lookup({ token });
      yield* stack.destroy();
      const program = (markdown: string) =>
        Effect.gen(function* () {
          const channel = yield* Slack.Channel("Team", { app });
          return yield* Slack.ChannelCanvas("Agreement", {
            app,
            channelId: channel.channelId,
            markdown,
          });
        });

      const created = yield* stack.deploy(program("## How we work\n\nfirst"));
      expect(yield* markdownOf(token, created.canvasId)).toContain("first");
      yield* stack.deploy(program("## How we work\n\nsecond"));
      expect(yield* markdownOf(token, created.canvasId)).toContain("second");

      yield* stack.destroy();
      expect(yield* markdownOf(token, created.canvasId)).toBeUndefined();
    }),
  { tags: ["provider:slack", "provider:slack:canvas", "live"], timeout: 120_000 },
);
