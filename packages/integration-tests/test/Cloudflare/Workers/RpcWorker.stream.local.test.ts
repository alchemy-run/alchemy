import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import StreamCallerWorker from "./fixtures/rpc-worker-stream/caller-worker.ts";
import StreamTargetRpcWorker from "./fixtures/rpc-worker-stream/target-worker.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

class WorkerNotReady extends Data.TaggedError("WorkerNotReady")<{
  status: number;
}> {}

/**
 * GET a route, retrying only while the freshly started workerd is not yet
 * serving (404 / 502+ while the dev registry propagates). A 500 is the
 * fixture's own report of a failed RPC call, so it is returned as-is for
 * assertion.
 */
const getReady = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.get(url).pipe(
      Effect.flatMap((res) =>
        res.status === 404 || res.status >= 502
          ? Effect.fail(new WorkerNotReady({ status: res.status }))
          : Effect.succeed(res),
      ),
      Effect.retry({
        while: (e) => e._tag === "WorkerNotReady",
        schedule: Schedule.max([
          Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("2 seconds")]),
          Schedule.recurs(10),
        ]),
      }),
    );
    return { status: res.status, body: yield* res.text };
  }).pipe(Effect.timeout("30 seconds"));

/**
 * `Cloudflare.RpcWorker.bind` must hand back a client whose
 * `RpcSchema.Stream` methods return a `Stream` — like a plain
 * `RpcClient` — instead of wrapping them in an `Effect` (#4464).
 *
 * The caller worker binds a target `RpcWorker` that serves one unary
 * method (`ping`) and two streams (`numbers`, `forever`) and exposes
 * each call over HTTP.
 */
test.provider(
  "local RpcWorker.bind returns Streams for RpcSchema.Stream methods",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          yield* StreamTargetRpcWorker;
          const caller = yield* StreamCallerWorker;
          return { callerUrl: caller.url.as<string>() };
        }),
      );

      // Dev marker: served from the local dev proxy, no cloud deploy ran.
      expect(deployed.callerUrl).toMatch(/^http:\/\/localhost:\d+$/);
      const url = deployed.callerUrl;

      // Unary control: the bound client still resolves plain Effect methods.
      const ping = yield* getReady(`${url}/ping`);
      expect(ping).toEqual({ status: 200, body: "pong" });

      // Streaming method: the call itself is a Stream and collects fully.
      const numbers = yield* getReady(`${url}/numbers`);
      expect({ status: numbers.status, body: JSON.parse(numbers.body) }).toEqual({
        status: 200,
        body: { isStream: true, values: [1, 2, 3] },
      });

      // Early cancellation: taking one element of an unbounded stream ends.
      const take = yield* getReady(`${url}/take`);
      expect({ status: take.status, body: JSON.parse(take.body) }).toEqual({
        status: 200,
        body: { isStream: true, values: [1] },
      });
    }).pipe(
      Effect.onExit(() => stack.destroy()),
      logLevel,
    ),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"],
    timeout: 180_000,
  },
);
