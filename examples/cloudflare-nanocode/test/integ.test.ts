import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Alchemy.localState(),
});
const stack = beforeAll(deploy(Stack), { timeout: 120_000 });
afterAll(destroy(Stack));
test(
  "the shipping clerk looks up the tracking code",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const track = client.get(url).pipe(
      Effect.flatMap((response) => response.text),
      Effect.retry({ times: 6, schedule: Schedule.exponential("500 millis") }),
    );
    expect(yield* track).toContain("DELTA-6732");
  }),
  { timeout: 90000 },
);
