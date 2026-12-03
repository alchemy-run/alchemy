import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as eventbridge from "@distilled.cloud/aws/eventbridge";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import GlueTestFunctionLive, {
  GlueTestFunction,
  LINEAGE_INPUT,
  LINEAGE_JOB,
  LINEAGE_NAMESPACE,
  LINEAGE_OUTPUT,
} from "./handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "GlueBindings");

// Lambda function URL cold-start (DNS, IAM propagation, init) can take well
// over 60s on a fresh deploy.
const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;
let functionArn: string;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// The shared Lambda fixture occasionally answers a transient 5xx under load
// (cold re-init, IAM propagation on the freshly attached policy that the
// handler's `Effect.orDie` surfaces as a 500). Retry only 5xx; a genuine
// 4xx/assertion failure surfaces immediately.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : Effect.succeed(response),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(6)]),
    }),
  );

const getJson = (path: string) =>
  send(HttpClientRequest.get(`${baseUrl}${path}`)).pipe(Effect.flatMap((r) => r.json));

const postJson = (path: string) =>
  send(HttpClientRequest.post(`${baseUrl}${path}`)).pipe(Effect.flatMap((r) => r.json));

describe.sequential(
  "Glue Bindings",
  {
    tags: [
      "provider:aws",
      "provider:aws:batch",
      "provider:aws:glue",
      "provider:aws:iam",
      "provider:aws:lambda",
      "provider:aws:s3",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* Effect.logInfo("Glue test setup: destroying previous resources");
        yield* sharedStack.destroy();

        yield* Effect.logInfo("Glue test setup: deploying fixture");
        const attrs = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* GlueTestFunction;
          }).pipe(Effect.provide(GlueTestFunctionLive)),
        );

        expect(attrs.functionUrl).toBeTruthy();
        baseUrl = attrs.functionUrl!.replace(/\/+$/, "");
        functionArn = attrs.functionArn;

        const readinessUrl = `${baseUrl}/bindings`;
        yield* Effect.logInfo(`Glue test setup: probing readiness at ${readinessUrl}`);
        yield* HttpClient.get(readinessUrl).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.tapError((error) =>
            Effect.logWarning(`Glue test setup: fixture not ready yet (${String(error)})`),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );

        // Glue's authorization layer caches IAM evaluations: a freshly created
        // role + inline policy is denied (`AccessDeniedException`) by the Glue
        // endpoint for ~3–5 minutes after `PutRolePolicy`, even though the
        // policy is attached (verified via CloudTrail: policy attached
        // 17:10:47Z, every glue:* call denied until exactly 17:15:50Z). Gate
        // the suite on the first job-scoped call succeeding so the tests
        // measure binding behavior, not IAM propagation.
        yield* Effect.logInfo("Glue test setup: waiting for IAM propagation");
        yield* HttpClient.get(`${baseUrl}/job-runs`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Glue IAM not propagated: ${response.status}`)),
          ),
          Effect.retry({
            schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(84)]),
          }),
        );
      }),
      { timeout: 900_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 300_000 });

    describe("binding registration", () => {
      test.provider("all thirty-four capabilities initialize in the runtime", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/bindings")) as { bound: string[] };
          expect(response.bound).toHaveLength(34);
        }),
      );
    });

    describe("GetJobRuns", () => {
      test.provider("lists the job's runs (injected job name)", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/job-runs")) as { count: number };
          expect(response.count).toBeGreaterThanOrEqual(0);
        }),
      );
    });

    describe("GetJobBookmark / ResetJobBookmark", () => {
      test.provider("both surface the typed missing-bookmark error", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/job-bookmark")) as { bookmark: string; reset: string };
          expect(response.bookmark).toBe("none");
          expect(response.reset).toBe("none");
        }),
      );
    });

    describe("StartJobRun / GetJobRun / BatchStopJobRun", () => {
      test.provider(
        "starts, reads, and stops a live run",
        () =>
          Effect.gen(function* () {
            const response = (yield* postJson("/job-run")) as {
              runId: string;
              state: string;
              stopSubmitted: number;
              stopErrors: number;
            };
            expect(response.runId).toMatch(/^jr_/);
            expect(response.state).toBeTruthy();
            expect(response.stopSubmitted + response.stopErrors).toBe(1);
          }),
        { timeout: 120_000 },
      );
    });

    describe("GetCrawler", () => {
      test.provider("reads the bound crawler's live state", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/crawler")) as { name: string; state: string };
          expect(response.name).toBeTruthy();
          expect(["READY", "RUNNING", "STOPPING"]).toContain(response.state);
        }),
      );
    });

    describe("StartCrawler / StopCrawler", () => {
      test.provider("stop on an idle crawler is the typed not-running", () =>
        Effect.gen(function* () {
          const response = (yield* postJson("/crawler-stop")) as { result: string };
          expect(response.result).toBe("not-running");
        }),
      );

      test.provider(
        "starts a crawl and cancels it",
        () =>
          Effect.gen(function* () {
            const response = (yield* postJson("/crawler-run")) as {
              started: string;
              stopped: string;
            };
            expect(["started", "already-running"]).toContain(response.started);
            expect(["stopped", "stopping", "not-running"]).toContain(response.stopped);
          }),
        { timeout: 120_000 },
      );
    });

    describe("GetTable / GetTables", () => {
      test.provider("reads the bound table's schema and the database's tables", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/table")) as {
            name: string;
            columns: string[];
            partitionKeys: string[];
            tables: string[];
          };
          expect(response.columns).toEqual(["id", "amount"]);
          expect(response.partitionKeys).toEqual(["dt"]);
          expect(response.tables).toContain(response.name);
        }),
      );
    });

    describe("SearchAssets", () => {
      test.provider(
        "finds the fixture's asset in the catalog",
        () =>
          Effect.gen(function* () {
            // A new asset takes up to a minute to reach the search index.
            const response = yield* getJson("/search-assets").pipe(
              Effect.map((body) => body as { found: boolean; name?: string; type?: string }),
              Effect.repeat({
                schedule: Schedule.spaced("5 seconds"),
                until: (body) => body.found,
                times: 18,
              }),
            );
            expect(response.found).toBe(true);
            expect(response.name).toBe("Alchemy bindings guide");
            expect(response.type).toBe("amazon::ReferenceLink");
          }),
        { timeout: 120_000 },
      );
    });

    describe("Partitions", () => {
      test.provider(
        "create, get, update, batch-create/update/get, list, batch-delete",
        () =>
          Effect.gen(function* () {
            const response = (yield* postJson("/partitions")) as {
              created: string[];
              updatedParam: string;
              batchErrors: number;
              batchUpdateErrors: number;
              bulkRead: number;
              bulkUpdatedParams: number;
              count: number;
              batchDeleteErrors: number;
              remaining: number;
            };
            expect(response.created).toEqual(["2026-01-01"]);
            expect(response.updatedParam).toBe("true");
            expect(response.batchErrors).toBe(0);
            expect(response.batchUpdateErrors).toBe(0);
            expect(response.bulkRead).toBe(3);
            expect(response.bulkUpdatedParams).toBe(2);
            expect(response.count).toBe(3);
            expect(response.batchDeleteErrors).toBe(0);
            expect(response.remaining).toBe(0);
          }),
        { timeout: 120_000 },
      );
    });

    describe("PostLineageEvent / GetLineageNode", () => {
      type LineageNode = {
        tag: "Ok" | "EntityNotFoundException";
        id: string;
        typeName: string;
        sourceIdentifier: string;
        eventTimestamp: string;
        upstream: string[];
        downstream: string[];
      };
      const node = (identifier: string) =>
        getJson(`/lineage-node?identifier=${encodeURIComponent(identifier)}`).pipe(
          Effect.map((response) => response as LineageNode),
        );

      test.provider(
        "posts a run and reads the job with its input and output datasets",
        () =>
          Effect.gen(function* () {
            const posted = (yield* postJson("/lineage")) as {
              eventTime: string;
              malformed: string;
            };
            expect(posted.malformed).toBe("InvalidInputException");

            // The graph keeps the nodes of earlier runs, so wait until the
            // job node carries this run's event time (stored to the second).
            const since = Math.floor(Date.parse(posted.eventTime) / 1000) * 1000;
            const job = yield* node(`${LINEAGE_NAMESPACE}.${LINEAGE_JOB}`).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("5 seconds"),
                until: (n) => n.tag === "Ok" && Date.parse(n.eventTimestamp) >= since,
                times: 24,
              }),
            );
            expect(job).toMatchObject({ tag: "Ok", typeName: "JobLineageNode" });

            const input = yield* node(`${LINEAGE_NAMESPACE}/${LINEAGE_INPUT}`);
            const output = yield* node(`${LINEAGE_NAMESPACE}/${LINEAGE_OUTPUT}`);
            expect(input).toMatchObject({ tag: "Ok", typeName: "DatasetLineageNode" });
            expect(output).toMatchObject({ tag: "Ok", typeName: "DatasetLineageNode" });
            expect(job.upstream).toContain(input.id);
            expect(job.downstream).toContain(output.id);
            expect(output.upstream).toContain(job.id);

            // A node id addresses the same node as its source identifier.
            const byId = yield* node(job.id);
            expect(byId.sourceIdentifier).toBe(`${LINEAGE_NAMESPACE}.${LINEAGE_JOB}`);
          }),
        { timeout: 180_000 },
      );

      test.provider("a node that doesn't exist is the typed not-found", () =>
        Effect.gen(function* () {
          const missing = yield* node(`${LINEAGE_NAMESPACE}.missing-job`);
          expect(missing.tag).toBe("EntityNotFoundException");
        }),
      );
    });

    describe("GetSystemTable", () => {
      test.provider("reads the bound system table's live status", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/system-table")) as {
            type: string;
            status: string;
            tableArn: string;
          };
          expect(response.type).toBe("GLUE_SESSIONS");
          expect(response.status).toBe("ACTIVE");
          expect(response.tableArn).toContain(":bucket/aws-glue/table/");
        }),
      );
    });

    describe("UpdateSystemTable", () => {
      test.provider("turns the bound system table on again and types an unknown action", () =>
        Effect.gen(function* () {
          const response = (yield* postJson("/system-table")) as { unknown: string };
          expect(response.unknown).toBe("InvalidInputException");
          // Turning on a table that is already on leaves it publishing.
          const settled = (yield* getJson("/system-table").pipe(
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (r) => (r as { status?: string }).status === "ACTIVE",
              times: 15,
            }),
          )) as { status: string };
          expect(settled.status).toBe("ACTIVE");
        }),
      );
    });

    describe("GetCatalogDiscovery / PutCatalogDiscovery", () => {
      test.provider(
        "reads the account's mode and puts it back unchanged",
        () =>
          Effect.gen(function* () {
            const response = (yield* postJson("/catalog-discovery")) as {
              before: string;
              after: string;
              errors: number;
            };
            expect(["OPTED_IN", "OPTED_OUT"]).toContain(response.before);
            expect(response.after).toBe(response.before);
            expect(response.errors).toBe(0);
          }),
        // The mode is one setting per account, shared with
        // CatalogDiscovery.test.ts.
        { exclusive: "aws:glue-catalog-discovery" },
      );
    });

    describe("GetGlossary / GetGlossaryTerm", () => {
      test.provider("reads the bound glossary and a term the stack declares", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/glossary")) as {
            description: string;
            declared: string;
          };
          expect(response.declared).toBe("Declared");
          expect(typeof response.description).toBe("string");
        }),
      );
    });

    describe("UpdateGlossary", () => {
      test.provider("changes the bound glossary's description", () =>
        Effect.gen(function* () {
          const response = (yield* postJson("/glossary")) as { description: string };
          expect(response.description).toBe("changed at runtime");
        }),
      );
    });

    describe("CreateGlossaryTerm / ListGlossaryTerms / UpdateGlossaryTerm / DeleteGlossaryTerm", () => {
      test.provider("makes, changes, lists and deletes a term at runtime", () =>
        Effect.gen(function* () {
          const response = yield* postJson("/glossary-terms");
          expect(response).toEqual({
            created: "Runtime",
            duplicate: "AlreadyExistsException",
            shortDescription: "changed",
            listed: ["Declared", "Runtime"],
            gone: "EntityNotFoundException",
            remaining: ["Declared"],
          });
        }),
      );
    });

    describe(
      "consumeJobEvents / consumeCrawlerEvents",
      { tags: ["provider:aws:eventbridge"] },
      () => {
        test.provider("the deploy created EventBridge rules targeting the function", () =>
          Effect.gen(function* () {
            // Out-of-band via distilled: the fixture's two consume* calls must
            // have materialized as rules on the default bus with the Lambda as
            // target.
            const { RuleNames } = yield* eventbridge.listRuleNamesByTarget({
              TargetArn: functionArn,
            });
            expect((RuleNames ?? []).length).toBeGreaterThanOrEqual(2);
          }),
        );
      },
    );
  },
);
