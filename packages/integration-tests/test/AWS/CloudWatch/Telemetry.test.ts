import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as Credentials from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as xray from "@distilled.cloud/aws/xray";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";
import {
  METRIC_NAME,
  TelemetryFunction,
  TelemetryFunctionLive,
  TelemetryLogGroup,
} from "./fixtures/telemetry-handler.ts";
import { SPAN_NAME, TracesFunction, TracesFunctionLive } from "./fixtures/traces-handler.ts";

const { test } = Test.make({ providers: AWS.providers() });

/** The logs policy `AWS.CloudWatch.Telemetry({ traces: true })` shares per account. */
const SHARED_POLICY = "AlchemyTransactionSearch";

class NotYetArrived extends Data.TaggedError("NotYetArrived")<{ readonly what: string }> {}

/**
 * The first log event in `logGroupName` since `startTime` that mentions
 * `marker`. FilterLogEvents scans in pages and may answer a page with no
 * events but a token, so every page is read.
 */
const loggedEvent = (logGroupName: string, marker: string, startTime: number, times: number) =>
  logs.filterLogEvents.pages({ logGroupName, filterPattern: `"${marker}"`, startTime }).pipe(
    Stream.flatMap((page) => Stream.fromIterable(page.events ?? [])),
    Stream.runHead,
    Effect.flatMap((found) =>
      found._tag === "Some"
        ? Effect.succeed(found.value)
        : Effect.fail(new NotYetArrived({ what: `${marker} in ${logGroupName}` })),
    ),
    // X-Ray creates `aws/spans` with the first span it delivers.
    Effect.catchTag("ResourceNotFoundException", () =>
      Effect.fail(new NotYetArrived({ what: logGroupName })),
    ),
    Effect.retry({
      while: (error) => error._tag === "NotYetArrived",
      schedule: Schedule.spaced("15 seconds"),
      times,
    }),
  );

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
  {
    tags: [
      "provider:aws",
      "provider:aws:cloudwatch",
      "provider:aws:lambda",
      "provider:aws:xray",
      "live",
    ],
  },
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
          const started = yield* Clock.currentTimeMillis;
          const run = `run-${started}`;
          const fnUrl = (fn.functionUrl as string).replace(/\/$/, "");
          yield* expectUrlContains(`${fnUrl}/emit?run=${run}`, run, { timeout: "120 seconds" });

          // The log record lands in the declared stream.
          const event = yield* loggedEvent(group.logGroupName, run, started, 8);
          expect(event.message).toContain(`cloudwatch-telemetry ${run}`);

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

    // Transaction Search is an account-wide setting other X-Ray tests see,
    // and each switch of it stays PENDING for about seven minutes, refusing
    // the next one: turning it on and back off takes over a quarter hour.
    test.provider.skipIf(!!process.env.FAST)(
      "traces: true turns Transaction Search on, exports spans, and leaves it on",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const before = yield* xray.getTraceSegmentDestination({});

          // The stack declares no Transaction Search: the layer turns it on.
          const { fn } = yield* stack.deploy(
            Effect.gen(function* () {
              const fn = yield* TracesFunction.pipe(Effect.provide(TracesFunctionLive));
              return { fn };
            }),
          );
          expect((yield* xray.getTraceSegmentDestination({})).Destination).toBe("CloudWatchLogs");

          const started = yield* Clock.currentTimeMillis;
          const run = `run-${started}`;
          const fnUrl = (fn.functionUrl as string).replace(/\/$/, "");
          yield* expectUrlContains(`${fnUrl}/emit?run=${run}`, run, { timeout: "120 seconds" });

          // CloudWatch refuses OTLP traces (400) until the switch is ACTIVE,
          // about seven minutes after it, so a span is sent on every poll
          // until one is kept in CloudWatch Logs.
          const client = yield* HttpClient.HttpClient;
          const span = yield* client.get(`${fnUrl}/emit?run=${run}`).pipe(
            Effect.andThen(loggedEvent("aws/spans", run, started, 0)),
            Effect.retry({
              while: (error) => error._tag === "NotYetArrived",
              schedule: Schedule.spaced("15 seconds"),
              times: 48,
            }),
          );
          expect(span.message).toContain(SPAN_NAME);
          expect(span.message).toContain("cloudwatch-traces-test");

          // Destroying the stack leaves Transaction Search and its shared
          // logs policy on: other stacks may be exporting traces too.
          yield* stack.destroy();
          expect((yield* xray.getTraceSegmentDestination({})).Destination).toBe("CloudWatchLogs");
          const policies = yield* logs.describeResourcePolicies({ limit: 50 });
          expect((policies.resourcePolicies ?? []).map((policy) => policy.policyName)).toContain(
            SHARED_POLICY,
          );

          // The layer never turns it off, so the test puts the account back.
          if (before.Destination !== "CloudWatchLogs") {
            yield* xray.updateTraceSegmentDestination({ Destination: "XRay" }).pipe(
              Effect.retry({
                while: (error) => error._tag === "TraceSegmentDestinationPending",
                schedule: Schedule.spaced("15 seconds"),
                times: 40,
              }),
            );
            yield* logs.deleteResourcePolicy({ policyName: SHARED_POLICY });
          }
        }),
      { timeout: 1_800_000, exclusive: "aws:xray-trace-destination" },
    );
  },
);
