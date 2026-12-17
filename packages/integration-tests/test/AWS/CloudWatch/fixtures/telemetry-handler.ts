import * as AWS from "@alchemy.run/aws";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Metric from "effect/Metric";

/** The log group the Function's OTLP logs land in. */
export const TelemetryLogGroup = AWS.Logs.LogGroup("CloudWatchTelemetryLogs", {
  retention: "1 day",
});

/** CloudWatch doesn't create streams for OTLP logs, so the stack declares one. */
export const TelemetryLogStream = Effect.gen(function* () {
  const group = yield* TelemetryLogGroup;
  return yield* AWS.Logs.LogStream("CloudWatchTelemetryStream", {
    logGroupName: group.logGroupName,
  });
});

/** The counter `GET /emit?run=<id>` adds one to, labelled with the run. */
export const METRIC_NAME = "alchemy_cloudwatch_telemetry_test";

const emitted = Metric.counter(METRIC_NAME, {
  description: "One per /emit request of the CloudWatch Telemetry test",
});

/**
 * Lambda fixture for Telemetry.test.ts. `GET /emit?run=<id>` adds one to a
 * counter labelled `run=<id>` and logs `cloudwatch-telemetry <id>`; the
 * invocation scope's flush exports both to CloudWatch through
 * `AWS.CloudWatch.Telemetry`, signed with the Function's role.
 */
export class TelemetryFunction extends Lambda.Function<Lambda.Function>()(
  "CloudWatchTelemetryFunction",
) {}

export const TelemetryFunctionLive = TelemetryFunction.make(
  { main: import.meta.url, functionUrl: true },
  Effect.gen(function* () {
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        if (url.pathname === "/emit") {
          const run = url.searchParams.get("run") ?? "none";
          yield* Metric.update(Metric.withAttributes(emitted, { run }), 1);
          yield* Effect.logInfo(`cloudwatch-telemetry ${run}`);
          return yield* HttpServerResponse.json({ emitted: run });
        }
        return HttpServerResponse.text("cloudwatch-telemetry-ok");
      }),
    };
  }).pipe(
    Effect.provide(
      AWS.CloudWatch.Telemetry({
        metrics: true,
        logs: TelemetryLogStream,
        serviceName: "cloudwatch-telemetry-test",
      }),
    ),
  ),
);

export default TelemetryFunctionLive;
