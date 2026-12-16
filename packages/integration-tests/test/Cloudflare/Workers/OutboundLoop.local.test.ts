import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

/**
 * An Effect Worker module deployed through the props-only API gets no
 * bridges, so workerd has no handler for it and sends the request out
 * through the outbound service to its own localhost URL. That used to loop
 * until the machine ran out of ports (#1232); it now answers 508 naming the
 * fix.
 */
test.provider(
  "an unbridged Effect Worker module answers 508 instead of looping",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const worker = yield* stack.deploy(
        Cloudflare.Worker("UnbridgedWorker", {
          main: new URL("./fixtures/fetch-binding/fetch-target.ts", import.meta.url).pathname,
        }),
      );
      expect(worker.url).toMatch(/^http:\/\/localhost:\d+$/);

      const client = yield* HttpClient.HttpClient;
      const res = yield* client
        .get(`${worker.url!}/`)
        .pipe(
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 10 }),
          Effect.timeout("20 seconds"),
        );
      expect(res.status).toBe(508);
      const body = yield* res.text;
      expect(body).toContain("Cloudflare.Worker(id, { main })");
      expect(body).toContain("yield*");

      yield* stack.destroy();
    }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"],
    timeout: 120_000,
  },
);
