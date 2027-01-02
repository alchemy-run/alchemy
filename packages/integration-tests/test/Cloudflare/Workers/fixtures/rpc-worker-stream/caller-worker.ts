import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";
import StreamTargetRpcWorker from "./target-worker.ts";

/**
 * Caller worker that binds {@link StreamTargetRpcWorker} with
 * `Cloudflare.RpcWorker.bind` and exposes one HTTP route per behavior
 * (#4464):
 *
 * - `GET /ping` — unary control: `target.ping({})`.
 * - `GET /numbers` — reports `Stream.isStream(target.numbers({}))` and
 *   collects the stream.
 * - `GET /take` — collects `Stream.take(target.forever({}), 1)`, which
 *   must finish after the first element even though `forever` never ends.
 *
 * Failures are reported as a 500 JSON body carrying the cause, so the test
 * output shows exactly how the bound client misbehaved.
 */
export default class StreamCallerWorker extends Cloudflare.Worker<StreamCallerWorker>()(
  "StreamCallerWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const target = yield* Cloudflare.RpcWorker.bind(StreamTargetRpcWorker);

    const collectStream = (route: string, value: unknown, stream: Stream.Stream<number, unknown>) =>
      Stream.isStream(value)
        ? Stream.runCollect(stream).pipe(
            Effect.map((chunk) =>
              HttpServerResponse.jsonUnsafe({ isStream: true, values: Array.from(chunk) }),
            ),
          )
        : Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { isStream: false, error: `${route} did not return a Stream` },
              { status: 500 },
            ),
          );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://caller").pathname;
        switch (path) {
          case "/ping": {
            const pong = yield* target.ping({});
            return HttpServerResponse.text(pong);
          }
          case "/numbers": {
            const numbers = target.numbers({});
            return yield* collectStream("/numbers", numbers, numbers);
          }
          case "/take": {
            const forever = target.forever({});
            return yield* collectStream("/take", forever, Stream.take(forever, 1));
          }
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe({ error: Cause.pretty(cause) }, { status: 500 }),
          ),
        ),
      ),
    };
  }),
) {}
