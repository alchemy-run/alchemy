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
  "classifies a batch of tickets",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const started = yield* post<{ batchId: string }>(
      `${url}/batches`,
      "The app crashes on login.\nPlease add a dark mode.",
    );
    expect(started.batchId).toStartWith("msgbatch_");

    const ended = yield* get<{ status: string; kinds?: Record<string, string> }>(
      `${url}/batches/${started.batchId}`,
    ).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("5 seconds"),
        until: (body) => body.status === "ended",
        times: 50,
      }),
    );
    expect(ended.kinds?.["ticket-0"]).toContain("bug");
    expect(ended.kinds?.["ticket-1"]).toContain("feature");
  }),
  { timeout: 300_000 },
);
