import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import DaytonaSandboxWorker from "./fixtures/DaytonaSandboxWorker.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), Daytona.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeDaytonaSandbox",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* DaytonaSandboxWorker;
    return { url: worker.url.as<string>() };
  }),
);
const deployed = beforeAll(Effect.andThen(destroy(stack), deploy(stack)), { timeout: 300_000 });
afterAll(destroy(stack));
test(
  "coding tools write, edit and read files in a Daytona sandbox",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const result = yield* client.get(url).pipe(
      Effect.flatMap((response) => response.text),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    expect(result).toContain("ready");
  }),
  {
    timeout: 90000,
    tags: ["provider:cloudflare", "provider:daytona", "provider:nanocode", "live"],
  },
);
