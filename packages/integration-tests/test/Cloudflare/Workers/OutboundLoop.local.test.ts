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
 * #1232: an Effect Worker + Workflow module deployed through the props-only
 * API gets no bridges, so workerd has no handler for the request that would
 * start the Workflow and sends it out through the outbound service to the
 * Worker's own localhost URL. That looped until the machine ran out of
 * ephemeral ports; it now answers 508 naming the fix.
 */
test.provider(
  "an unbridged Effect Worker + Workflow module answers 508 instead of looping",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const worker = yield* stack.deploy(
        Cloudflare.Worker("AppWorker", {
          main: new URL("./fixtures/unbridged-workflow/worker.ts", import.meta.url).pathname,
          env: {
            GuideWorkflow: Cloudflare.Workflow("GuideWorkflow", { className: "GuideWorkflow" }),
          },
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
