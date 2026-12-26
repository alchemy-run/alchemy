import * as SessionClient from "@alchemy.run/ai/SessionClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Worker from "./fixtures/ProcessClient.ts";
import Host from "./fixtures/ProcessHost.ts";
import { serving } from "./fixtures/serving.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeProcessSplit",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    yield* Host;
    const worker = yield* Worker;
    return { url: worker.url.as<string>() };
  }),
);
const deployed = beforeAll(
  Effect.andThen(destroy(stack), deploy(stack)).pipe(Effect.tap((out) => serving(out.url))),
  { timeout: 180_000 },
);
afterAll(destroy(stack));
test(
  "the public Worker addresses the same private session on each call",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const read = client.get(url).pipe(
      Effect.flatMap((response) => response.json),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    expect(yield* read).toEqual({ text: "first-marker", count: 2 });
    expect(yield* read).toEqual({ text: "first-marker", count: 2 });
    const replay = yield* SessionClient.events(url.replace(/^http/, "ws"), {
      after: 1,
      reconnect: (_closed, attempt) => (attempt <= 4 ? "1 second" : undefined),
    }).pipe(
      Stream.filter((event) => event.type === "item"),
      Stream.runHead,
      Effect.timeout("10 seconds"),
    );
    expect(replay).toMatchObject({
      value: { seq: 2, item: { type: "assistant", text: "first-marker" } },
    });
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
