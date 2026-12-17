import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import VisionWorker from "./fixtures/VisionWorker.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeVision",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* VisionWorker;
    return { url: worker.url.as<string>() };
  }),
);
const deployed = beforeAll(Effect.andThen(destroy(stack), deploy(stack)), { timeout: 120_000 });
afterAll(destroy(stack));
test(
  "each Durable Object receives the image and session header from its own MCP call",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const owners = yield* client.get(url).pipe(
      Effect.flatMap((response) => response.json),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    expect(owners).toEqual(["Viewer/first", "Viewer/second"]);
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
