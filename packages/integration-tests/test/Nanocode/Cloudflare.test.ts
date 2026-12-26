import type { SessionEntry } from "@alchemy.run/ai/Session";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import { edgeClient, serving } from "./fixtures/serving.ts";
import Worker from "./fixtures/Worker.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeCloudflare",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Worker;
    return { url: worker.url.as<string>() };
  }),
);
const deployed = beforeAll(
  Effect.andThen(destroy(stack), deploy(stack)).pipe(
    // `/attempts` only reads.
    Effect.tap(({ url }) => serving(new URL("/attempts", url).href)),
  ),
  { timeout: 180_000 },
);
afterAll(destroy(stack));
test(
  "a Durable Object runs a Nanocode tool and replays its answer",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = yield* HttpClient.HttpClient;
    let tries = 0;
    const read = Effect.suspend(() => client.get(`${url}?key=total-${tries}`)).pipe(
      Effect.flatMap((response) =>
        response.status === 200
          ? response.json
          : Effect.flatMap(response.text, (body) => {
              tries++;
              return Effect.fail(new Error(`${response.status}: ${body}`));
            }),
      ),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    const entries = (yield* read) as SessionEntry[];
    const tool = entries.find(({ item }) => item.type === "tool" && !item.isError)?.item;
    expect(tool).toMatchObject({ name: "add", isError: false });
    expect(tool?.type === "tool" ? tool.output : "").toContain("1005");
    expect(yield* read).toEqual(entries);
  }).pipe(Effect.provide(edgeClient)),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "an alarm resumes an evicted send without a second request to the session",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    yield* client
      .get(new URL("/send", url).href)
      .pipe(Effect.retry({ times: 3, schedule: Schedule.spaced("1 second") }));
    const attempts = yield* client.get(new URL("/attempts", url).href).pipe(
      Effect.flatMap((response) => response.json),
      Effect.retry({ times: 3, schedule: Schedule.spaced("1 second") }),
      Effect.repeat({
        while: (n) => Number(n) < 2,
        times: 9,
        schedule: Schedule.spaced("2 seconds"),
      }),
    );
    expect(attempts).toBe(2);
    const history = yield* client.get(new URL("/result", url).href).pipe(
      Effect.flatMap((response) => response.json),
      Effect.repeat({
        while: (entries) => Array.isArray(entries) && entries.length < 2,
        times: 5,
        schedule: Schedule.spaced("500 millis"),
      }),
    );
    expect(history).toMatchObject([
      { item: { type: "user", text: "resume this" } },
      { item: { type: "assistant", text: "resumed" } },
    ]);
  }).pipe(Effect.provide(edgeClient)),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);

test(
  "eviction after a D1 insert recovers its receipt without writing twice",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    yield* client.get(new URL("/write", url).href);
    const result = yield* client.get(new URL("/receipt", url).href).pipe(
      Effect.flatMap((response) => response.json),
      Effect.retry({ times: 3, schedule: Schedule.spaced("1 second") }),
      Effect.repeat({
        while: (data) => (data as { items: SessionEntry[] }).items.length < 4,
        times: 9,
        schedule: Schedule.spaced("2 seconds"),
      }),
    );
    expect(result).toMatchObject({
      writes: 1,
      items: [
        { item: { type: "user" } },
        { item: { type: "assistant" } },
        { item: { type: "tool", isError: true } },
        { item: { type: "assistant", text: "receipt-1" } },
      ],
    });
  }).pipe(Effect.provide(edgeClient)),
  { timeout: 60000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
