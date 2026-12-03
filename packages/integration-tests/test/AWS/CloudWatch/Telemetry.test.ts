import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as Credentials from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";
import {
  METRIC_NAME,
  TelemetryFunction,
  TelemetryFunctionLive,
  TelemetryLogGroup,
} from "./fixtures/telemetry-handler.ts";

const { test } = Test.make({ providers: AWS.providers() });

class NotYetArrived extends Data.TaggedError("NotYetArrived")<{ readonly what: string }> {}

/**
 * Run a PromQL instant query against CloudWatch's Prometheus-compatible
 * API, signed with the deployer's credentials. OTel metrics are invisible
 * to GetMetricData and ListMetrics; PromQL is how they are read.
 */
const promql = Effect.fn(function* (query: string) {
  const credentials = yield* yield* Credentials.Credentials;
  const region = yield* yield* Region;
  const body = new URLSearchParams({ query }).toString();
  const signed = yield* SigV4.sign({
    method: "POST",
    url: `https://monitoring.${region}.amazonaws.com/api/v1/query`,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    accessKeyId: Redacted.value(credentials.accessKeyId),
    secretAccessKey: credentials.secretAccessKey,
    sessionToken: credentials.sessionToken,
    service: "monitoring",
    region,
  });
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(signed.url).pipe(
      HttpClientRequest.bodyText(body, "application/x-www-form-urlencoded"),
      HttpClientRequest.setHeaders(signed.headers),
    ),
  );
  const text = yield* response.text;
  expect({ status: response.status, text }).toEqual({ status: 200, text });
  return JSON.parse(text) as { data: { result: { metric: Record<string, string> }[] } };
});

describe(
  "AWS.CloudWatch.Telemetry",
  { tags: ["provider:aws", "provider:aws:cloudwatch", "provider:aws:lambda", "live"] },
  () => {
    test.provider(
      "a Lambda exports metrics and logs to CloudWatch over signed OTLP",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const { fn, group } = yield* stack.deploy(
            Effect.gen(function* () {
              const group = yield* TelemetryLogGroup;
              const fn = yield* TelemetryFunction.pipe(Effect.provide(TelemetryFunctionLive));
              return { fn, group };
            }),
          );

          // A marker unique to this run, so neither check matches an
          // earlier run's data.
          const run = `run-${yield* Clock.currentTimeMillis}`;
          const fnUrl = (fn.functionUrl as string).replace(/\/$/, "");
          yield* expectUrlContains(`${fnUrl}/emit?run=${run}`, run, { timeout: "120 seconds" });

          // The log record lands in the declared stream.
          const events = yield* logs
            .filterLogEvents({ logGroupName: group.logGroupName, filterPattern: `"${run}"` })
            .pipe(
              Effect.flatMap((result) =>
                (result.events ?? []).length > 0
                  ? Effect.succeed(result.events!)
                  : Effect.fail(new NotYetArrived({ what: "log record" })),
              ),
              Effect.retry({
                while: (error) => error._tag === "NotYetArrived",
                schedule: Schedule.spaced("5 seconds"),
                times: 24,
              }),
            );
          expect(events[0]?.message).toContain(`cloudwatch-telemetry ${run}`);

          // The metric is queryable with PromQL, labelled with the run and
          // the exported service.name.
          const series = yield* promql(`${METRIC_NAME}{run="${run}"}`).pipe(
            Effect.flatMap((result) =>
              result.data.result.length > 0
                ? Effect.succeed(result.data.result)
                : Effect.fail(new NotYetArrived({ what: "metric series" })),
            ),
            Effect.retry({
              while: (error) => error._tag === "NotYetArrived",
              schedule: Schedule.spaced("10 seconds"),
              times: 18,
            }),
          );
          expect(JSON.stringify(series[0]?.metric)).toContain("cloudwatch-telemetry-test");

          yield* stack.destroy();
        }),
      { timeout: 600_000 },
    );
  },
);
