import { expect } from "bun:test";
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Cloudflare.state(),
});

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 240_000 });

const { executeWhenReady } = Test;

const post = <A>(url: string, body: string) =>
  Effect.gen(function* () {
    const res = yield* executeWhenReady(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body)),
    );
    expect(res.status).toBeLessThan(300);
    return (yield* res.json) as A;
  });

const get = <A>(url: string) =>
  Effect.gen(function* () {
    const res = yield* executeWhenReady(HttpClientRequest.get(url));
    expect(res.status).toBe(200);
    return (yield* res.json) as A;
  });

test(
  "classifies a ticket and counts its tokens",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const ticket = "The app crashes every time I open the settings page.";

    const classified = yield* post<{ kind: string; outputTokens: number }>(
      `${url}/classify`,
      ticket,
    );
    expect(classified.kind).toContain("bug");
    expect(classified.outputTokens).toBeGreaterThan(0);

    const counted = yield* post<{ inputTokens: number }>(`${url}/count`, ticket);
    expect(counted.inputTokens).toBeGreaterThan(10);
    expect(counted.inputTokens).toBeLessThan(100);

    const model = yield* get<{ id: string; maxInputTokens: number }>(`${url}/model`);
    expect(model.id).toStartWith("claude-haiku-4-5");
    expect(model.maxInputTokens).toBeGreaterThanOrEqual(200_000);
  }),
  { timeout: 120_000 },
);

test(
  "summarizes an uploaded file",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const summarized = yield* post<{ summary: string }>(
      `${url}/summaries`,
      "The heliotrope is a flowering plant that turns its leaves toward the sun through the day.",
    );
    expect(summarized.summary.toLowerCase()).toContain("heliotrope");
  }),
  { timeout: 120_000 },
);

test(
  "starts a batch of tickets, reads its status, and cancels or collects it",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const started = yield* post<{ batchId: string }>(
      `${url}/batches`,
      "The app crashes on login.\nPlease add a dark mode.",
    );
    expect(started.batchId).toStartWith("msgbatch_");

    // A batch is processed in the background: most end within minutes, and
    // Anthropic allows up to a day. Wait a minute and a half for this one.
    const read = yield* get<{ status: string; kinds?: Record<string, string> }>(
      `${url}/batches/${started.batchId}`,
    ).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("5 seconds"),
        until: (body) => body.status === "ended",
        times: 18,
      }),
    );
    expect(["in_progress", "ended"]).toContain(read.status);

    if (read.status === "ended") {
      // Reading the answers deleted the batch.
      expect(read.kinds?.["ticket-0"]).toContain("bug");
      expect(read.kinds?.["ticket-1"]).toContain("feature");
    } else {
      // Still running: cancel it, so the test leaves nothing behind.
      const res = yield* executeWhenReady(
        HttpClientRequest.delete(`${url}/batches/${started.batchId}`),
      );
      expect(res.status).toBe(200);
      expect(((yield* res.json) as { was: string }).was).toBe("in_progress");
      // A cancelled batch ends within moments; delete it once it has.
      const remove = Effect.gen(function* () {
        const removed = yield* executeWhenReady(
          HttpClientRequest.delete(`${url}/batches/${started.batchId}`),
        );
        return ((yield* removed.json) as { was: string }).was;
      });
      const was = yield* remove.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (status) => status === "ended",
          times: 20,
        }),
      );
      expect(was).toBe("ended");
    }
  }),
  { timeout: 240_000 },
);
