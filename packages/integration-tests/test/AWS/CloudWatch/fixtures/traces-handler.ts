import * as AWS from "@alchemy.run/aws";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** The span `GET /emit?run=<id>` records, with a `run` attribute. */
export const SPAN_NAME = "cloudwatch-telemetry.emit";

/**
 * Lambda fixture for the traces case of Telemetry.test.ts: `GET /emit?run=<id>`
 * records one span, which the invocation scope's flush exports to
 * CloudWatch's OTLP traces endpoint through `AWS.CloudWatch.Telemetry`.
 */
export class TracesFunction extends Lambda.Function<Lambda.Function>()(
  "CloudWatchTracesFunction",
) {}

export const TracesFunctionLive = TracesFunction.make(
  { main: import.meta.url, functionUrl: true },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        if (url.pathname === "/emit") {
          const run = url.searchParams.get("run") ?? "none";
          yield* Effect.void.pipe(Effect.withSpan(SPAN_NAME, { attributes: { run } }));
          return yield* HttpServerResponse.json({ emitted: run });
        }
        return HttpServerResponse.text("cloudwatch-traces-ok");
      }),
    };
  }).pipe(
    Effect.provide(
      AWS.CloudWatch.Telemetry({ traces: true, serviceName: "cloudwatch-traces-test" }),
    ),
  ),
);

export default TracesFunctionLive;
