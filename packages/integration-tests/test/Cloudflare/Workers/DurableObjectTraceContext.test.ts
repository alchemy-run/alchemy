import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import Stack from "./fixtures/do-trace-context/stack.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
});

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const SpanIds = Schema.Struct({ traceId: Schema.String, spanId: Schema.String });
const Observed = Schema.Struct({
  caller: SpanIds,
  object: Schema.NullOr(SpanIds),
});

/** Ask a caller Worker to call `Traced` and report both sides' spans. */
const observe = Effect.fn(function* (url: string) {
  const client = yield* HttpClient.HttpClient;
  return yield* client.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.fail(new Error(`caller not ready: ${response.status}`)),
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(Observed)),
    // Fresh workers.dev URLs take a few seconds to serve.
    Effect.retry({
      schedule: Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("3 seconds")]),
      times: 20,
    }),
  );
});

describe(
  "Durable Object trace context across scripts",
  { tags: ["provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    test(
      "from(worker, { traceContext: true }) parents the object's spans on the caller's span",
      Effect.gen(function* () {
        const { tracedUrl } = yield* stack;
        const { caller, object } = yield* observe(tracedUrl);
        expect(object).toEqual(caller);
      }),
      { timeout: 120_000 },
    );

    test(
      "from(worker) leaves the trace context out by default",
      Effect.gen(function* () {
        const { untracedUrl } = yield* stack;
        const { caller, object } = yield* observe(untracedUrl);
        expect(object?.traceId).not.toBe(caller.traceId);
      }),
      { timeout: 120_000 },
    );
  },
);
