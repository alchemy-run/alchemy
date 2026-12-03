import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import CloudWatchOmniTestFunctionLive, {
  CloudWatchOmniTestFunction,
  LOOKUP_CSV,
} from "./fixtures/handler.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "CloudWatchOmniBindings");

let baseUrl: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

class FixtureError extends Data.TaggedError("FixtureError")<{
  readonly status: number;
  readonly body: string;
}> {
  override get message() {
    return `${this.status}: ${this.body}`;
  }
}

// A fresh role's grants take up to a minute to propagate, and the handler's
// answers 503 for a grant that is still propagating. Retry only 5xx; a 4xx
// carries the fixture's error and fails at once.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? Effect.succeed(response)
        : response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(
                response.status >= 500
                  ? new TransientUpstream({ status: response.status, body })
                  : new FixtureError({ status: response.status, body }),
              ),
            ),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.spaced("5 seconds"),
      times: 12,
    }),
  );

const getJson = (path: string) =>
  send(HttpClientRequest.get(`${baseUrl}${path}`)).pipe(
    Effect.flatMap((r) => r.json),
    Effect.map((json) => json as any),
  );

const postJson = (path: string) =>
  send(HttpClientRequest.post(`${baseUrl}${path}`)).pipe(
    Effect.flatMap((r) => r.json),
    Effect.map((json) => json as any),
  );

describe.sequential(
  "CloudWatchOmni Bindings",
  { tags: ["provider:aws", "provider:aws:cloudwatchomni", "provider:aws:lambda", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();

        const { functionUrl } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* CloudWatchOmniTestFunction;
          }).pipe(Effect.provide(CloudWatchOmniTestFunctionLive)),
        );

        expect(functionUrl).toBeTruthy();
        baseUrl = functionUrl!.replace(/\/+$/, "");

        // A 200 from a bound read means the URL serves and the fresh role's
        // policy has propagated.
        yield* HttpClient.get(`${baseUrl}/lookup`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 50 }),
        );
      }),
      { timeout: 240_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 120_000 });

    describe("binding registration", () => {
      test.provider("all 9 capabilities initialize in the runtime", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/bindings");
          expect(response.bound).toHaveLength(9);
        }),
      );
    });

    describe("GetLookup", () => {
      test.provider("reads the bound lookup table's metadata", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/lookup");
          expect(response.arn).toContain(":lookup/");
          expect(response.columns).toEqual(["service", "team"]);
          expect(response.rowCount).toBe(2);
        }),
      );
    });

    describe("GetLookupData", () => {
      test.provider("reads the bound lookup table's rows", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/lookup-data");
          expect(response.rows.replaceAll("\r\n", "\n").trimEnd()).toBe(LOOKUP_CSV);
        }),
      );
    });

    describe("GetExperiment", () => {
      test.provider("reads the bound experiment", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/experiment");
          expect(response.experimentId).toMatch(/^exp-/);
          expect(response.serviceName).toBe("alchemy-test-bindings-agent");
        }),
      );
    });

    describe("PutExperimentRunResults / CompleteExperimentRun", () => {
      test.provider("reports a case and completes the run", (_stack) =>
        Effect.gen(function* () {
          const response = yield* postJson("/runs?runId=alchemy-run-completed");
          expect(response.runCreated).toBe(true);
          expect(response.caseWrites).toEqual(["case-1"]);
          expect(response.status).toBe("COMPLETED");

          // Out-of-band: the run exists on the experiment, as reported.
          const { experimentId } = yield* getJson("/experiment");
          const { run } = yield* omni.getExperimentRun({
            experimentId,
            runId: "alchemy-run-completed",
          });
          expect(run.source).toBe("REPORTED");
          expect(run.status).toBe("COMPLETED");
          expect(run.producer?.name).toBe("alchemy-bindings-test");
        }),
      );
    });

    describe("StopExperimentRun", () => {
      test.provider("stops a reported run", (_stack) =>
        Effect.gen(function* () {
          const response = yield* postJson("/runs/stop?runId=alchemy-run-stopped");
          expect(response.status).toBe("DID_NOT_FINISH");
          expect(response.statusReason).toBe("STOPPED");
        }),
      );
    });

    describe("GetExperimentRun", () => {
      test.provider("reads a run of the bound experiment", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/run?runId=alchemy-run-completed");
          expect(response.runId).toBe("alchemy-run-completed");
          expect(response.source).toBe("REPORTED");
          expect(response.status).toBe("COMPLETED");
        }),
      );
    });

    describe("ListExperimentRuns", () => {
      test.provider("lists the runs of the bound experiment", (_stack) =>
        Effect.gen(function* () {
          const response = yield* getJson("/runs");
          expect(response.runIds).toContain("alchemy-run-completed");
          expect(response.runIds).toContain("alchemy-run-stopped");
        }),
      );
    });
  },
);
