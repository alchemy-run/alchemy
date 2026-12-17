import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import SandboxWorker from "./fixtures/SandboxWorker.ts";

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeSandbox",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* SandboxWorker;
    return { url: worker.url.as<string>() };
  }),
);
const deployed = beforeAll(Effect.andThen(destroy(stack), deploy(stack)), { timeout: 120_000 });
afterAll(destroy(stack));
test(
  "coding tools write, edit and read files in a Cloudflare Container",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const result = yield* client.get(url).pipe(
      Effect.flatMap((response) => response.text),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    expect(JSON.parse(result)).toMatchObject({ exitCode: 0, stdout: "ready" });
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
