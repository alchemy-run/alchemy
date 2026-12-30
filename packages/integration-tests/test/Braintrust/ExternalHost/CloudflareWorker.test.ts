import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as aclsApi from "@distilled.cloud/braintrust/acls";
import * as datasetsApi from "@distilled.cloud/braintrust/datasets";
import * as experimentsApi from "@distilled.cloud/braintrust/experiments";
import * as logsApi from "@distilled.cloud/braintrust/logs";
import type { Plan } from "alchemy/Plan";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { eventually } from "../lookup.ts";
import GrantsReadWrite from "./fixtures/grants-read-write.ts";
import GrantsRead from "./fixtures/grants-read.ts";
import { GrantsDataset, GrantsProject } from "./fixtures/grants.ts";
import BraintrustWorker, { Dataset, Echo, Experiment, Secret } from "./fixtures/worker.ts";

const testOptions = { providers: Layer.mergeAll(Braintrust.providers(), Cloudflare.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "BraintrustExternalHost", import.meta.url);

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

let url: string;
let datasetId: string;
let experimentName: string;
let ids: { project: string; experiment: string; secret: string; fn: string };

// A new host token and its ACLs take a while to reach Braintrust, and fresh
// writes a while to show: retry while the Worker isn't answering yet, while a
// route fails with one of these tags, or while `until` rejects the result.
// Any other failure is returned at once, so the test shows Braintrust's error.
const PROPAGATING = new Set(["Unauthorized", "ResourceInaccessible"]);

const call = (route: string, until: (result: any) => boolean = () => true) =>
  HttpClient.get(`${url}${route}`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.timeout("10 seconds"),
    Effect.map((body) => body as Body),
    Effect.flatMap((body) =>
      (body.ok && !until(body.result)) || (!body.ok && body.tag && PROPAGATING.has(body.tag))
        ? Effect.fail({ _tag: "NotYet" as const, body })
        : Effect.succeed(body),
    ),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 10 }),
    Effect.catchTag("NotYet", ({ body }) => Effect.succeed(body)),
  );

const hasEvent = (id: string) => (page: { events: { id: string }[] }) =>
  page.events.some((event) => event.id === id);

// The bound OpenAI key is fake, so OpenAI's own 401 (`Unauthorized`) proves the
// proxy used it. The gateway's own refusals have their own tags: no usable
// secret is `AIProviderNotConfigured`, a rejected host key `GatewayAuthFailed`.
const reachedOpenAi = (result: { tag: string }) => result.tag === "Unauthorized";

const program = Effect.gen(function* () {
  const worker = yield* BraintrustWorker;
  const experiment = yield* Experiment;
  const echo = yield* Echo;
  const dataset = yield* Dataset;
  return {
    url: worker.url.as<string>(),
    datasetId: dataset.datasetId,
    experimentName: experiment.name,
    ids: {
      project: dataset.projectId,
      experiment: experiment.experimentId,
      secret: (yield* Secret).aiSecretId,
      fn: echo.functionId,
    },
  };
});

/** The service account the bindings created for the stack's one host. */
const hostAccountOf = <E, R>(plan: Effect.Effect<Plan, E, R>) =>
  plan.pipe(
    Effect.map((plan) => {
      const account = Object.values(plan.resources).find(
        (node) => node.resource.Type === "Braintrust.ServiceAccount",
      );
      const id: unknown = account?.state?.attr?.serviceAccountId;
      expect(id).toBeTypeOf("string");
      return id as string;
    }),
  );

const hostAccountId = hostAccountOf(sharedStack.plan(program));

// Out-of-band calls resolve the same Braintrust credentials the deploy uses.
const BraintrustHttp = Layer.mergeAll(
  Braintrust.BraintrustAuth,
  Braintrust.fromAuthProvider(),
  FetchHttpClient.layer,
);

// Feedback lands on the row it names: a score in its `scores`, a comment in
// its `comments`. Read back out of band, once the write shows.
const logRow = (id: string, check: (row: logsApi.ProjectLogsEvent | undefined) => void) =>
  eventually(
    logsApi.fetchProjectLogEvents({ project_id: ids.project, limit: 100 }).pipe(
      Effect.map(({ events }) => events.find((event) => event.id === id)),
      Effect.provide(BraintrustHttp),
    ),
    check,
  );

const experimentRow = (
  id: string,
  check: (row: experimentsApi.ExperimentEvent | undefined) => void,
) =>
  eventually(
    experimentsApi.fetchExperimentEvents({ experiment_id: ids.experiment, limit: 100 }).pipe(
      Effect.map(({ events }) => events.find((event) => event.id === id)),
      Effect.provide(BraintrustHttp),
    ),
    check,
  );

const datasetRow = (id: string, check: (row: datasetsApi.DatasetEvent | undefined) => void) =>
  eventually(
    datasetsApi.fetchDatasetEvents({ dataset_id: datasetId, limit: 100 }).pipe(
      Effect.map(({ events }) => events.find((event) => event.id === id)),
      Effect.provide(BraintrustHttp),
    ),
    check,
  );

const commentsOf = (row: { comments?: ReadonlyArray<unknown> | null } | undefined) =>
  (row?.comments ?? []).map((entry) => (entry as { comment?: { text?: string } }).comment?.text);

/** The account's direct permissions, as `<object type>:<id>:<permission>[:<restriction>]`. */
const grantsOf = (serviceAccountId: string) =>
  Stream.runCollect(aclsApi.listOrgAcls.items({ user_id: serviceAccountId })).pipe(
    Effect.map((acls) =>
      acls
        // Braintrust adds an Owner role ACL on each experiment the host launches.
        .filter((acl) => acl.permission && !acl.role_id)
        .map(
          (acl) =>
            `${acl.object_type}:${acl.object_id}:${acl.permission}${acl.restrict_object_type ? `:${acl.restrict_object_type}` : ""}`,
        )
        .sort(),
    ),
    Effect.provide(BraintrustHttp),
  );

const expectOk = (body: Body) => expect({ ok: body.ok, error: body.error }).toEqual({ ok: true });

// The dataset and logs tests restore, summarize and count rows they share.
describe.sequential(
  "Braintrust bindings on a Cloudflare Worker",
  { tags: ["provider:braintrust", "provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const out = yield* sharedStack.deploy(program);
        url = out.url;
        datasetId = out.datasetId;
        experimentName = out.experimentName;
        ids = out.ids;
        // A fresh workers.dev URL takes a while to answer; wait here so each
        // test's retries cover only Braintrust's own propagation.
        yield* HttpClient.get(url).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(response.status),
          ),
          Effect.retry({ schedule: Schedule.spaced("6 seconds"), times: 10 }),
        );
      }),
      { timeout: 600_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "ReadWriteProjectLogs fetches the project's logs",
      Effect.gen(function* () {
        const inserted = yield* call("/logs/insert");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-log"]);
        const body = yield* call("/logs", hasEvent("worker-log"));
        expectOk(body);
        expect(hasEvent("worker-log")(body.result)).toBe(true);
      }),
    );

    test(
      "ReadExperiment fetches and summarizes the experiment",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertExperimentEvents?id=worker-read-result"));
        const body = yield* call("/experiment", (result) =>
          hasEvent("worker-read-result")(result.page),
        );
        expectOk(body);
        expect(hasEvent("worker-read-result")(body.result.page)).toBe(true);
        expect(body.result.summary.experiment_url).toContain("/experiments/");
      }),
    );

    test(
      "ReadWriteDataset fetches and summarizes the dataset",
      Effect.gen(function* () {
        const inserted = yield* call("/dataset/insert?id=worker-summarized");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-summarized"]);
        // The summary counts a new record a moment after a fetch returns it.
        const body = yield* call(
          "/dataset",
          (result) =>
            hasEvent("worker-summarized")(result.page) &&
            result.summary.data_summary.total_records === result.page.events.length,
        );
        expectOk(body);
        expect(hasEvent("worker-summarized")(body.result.page)).toBe(true);
        expect(body.result.summary.data_summary.total_records).toBe(body.result.page.events.length);
      }),
    );

    test(
      "RestoreDataset restores the dataset to an earlier version",
      Effect.gen(function* () {
        expectOk(yield* call("/dataset/insert?id=restore-kept"));
        const page = yield* call("/dataset", (result) => hasEvent("restore-kept")(result.page));
        expectOk(page);
        const kept = page.result.page.events.find((event: any) => event.id === "restore-kept");
        expectOk(yield* call("/dataset/insert?id=restore-dropped"));
        // A restore right after an insert misses it for a while; restoring the
        // same version again is a no-op once done.
        const restored = yield* call(
          `/dataset/restore?version=${kept._xact_id}`,
          (result) => result.rows_deleted > 0,
        );
        expectOk(restored);
        expect(restored.result).toMatchObject({ rows_restored: 0, rows_deleted: 1 });
        // A read lags the restore for a while.
        const after = yield* call(
          "/dataset",
          (result) => !hasEvent("restore-dropped")(result.page),
        );
        expectOk(after);
        const ids = after.result.page.events.map((event: any) => event.id);
        expect(ids).toContain("restore-kept");
        expect(ids).not.toContain("restore-dropped");
      }),
    );

    test(
      "WriteProjectLogs logs an event and feedback",
      Effect.gen(function* () {
        const inserted = yield* call("/logs/write");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-write-log"]);
        // An insert that lands after the feedback replaces the row and drops its scores.
        yield* logRow("worker-write-log", (row) => expect(row?.input).toBe("q"));
        expectOk(yield* call("/logs/feedback"));
        yield* logRow("worker-write-log", (row) => expect(row?.scores).toEqual({ helpful: 1 }));
      }),
    );

    test(
      "WriteExperiment records a result and feedback",
      Effect.gen(function* () {
        const inserted = yield* call("/experiment/write");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-result"]);
        yield* experimentRow("worker-result", (row) => expect(row?.output).toBe("a"));
        expectOk(yield* call("/experiment/feedback"));
        yield* experimentRow("worker-result", (row) =>
          expect(commentsOf(row)).toContain("checked"),
        );
      }),
    );

    test(
      "InvokeFunction runs the bound function",
      Effect.gen(function* () {
        const body = yield* call("/invoke");
        expectOk(body);
        expect(body.result).toEqual({ echo: "hi" });
      }),
    );

    test(
      "LaunchEval runs an eval in the project",
      Effect.gen(function* () {
        const body = yield* call(`/eval?dataset=${datasetId}`);
        expectOk(body);
        expect(body.result.experimentUrl).toContain("/experiments/");
      }),
    );

    test(
      "ProxyChatCompletions calls OpenAI with the bound secret's key",
      Effect.gen(function* () {
        const body = yield* call("/proxy", reachedOpenAi);
        expectOk(body);
        expect(body.result.tag).toBe("Unauthorized");
      }),
    );

    test(
      "FetchProjectLogs fetches the project's logs",
      Effect.gen(function* () {
        const inserted = yield* call("/InsertProjectLogs?id=worker-fetch-log");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-fetch-log"]);
        const body = yield* call("/FetchProjectLogs", hasEvent("worker-fetch-log"));
        expectOk(body);
        expect(hasEvent("worker-fetch-log")(body.result)).toBe(true);
      }),
    );

    test(
      "ReadProjectLogs fetches the project's logs",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertProjectLogs?id=worker-read-log"));
        const body = yield* call("/ReadProjectLogs", hasEvent("worker-read-log"));
        expectOk(body);
        expect(hasEvent("worker-read-log")(body.result)).toBe(true);
      }),
    );

    test(
      "ProjectLogFeedback scores a logged event",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertProjectLogs?id=worker-log-feedback"));
        expectOk(yield* call("/ProjectLogFeedback?id=worker-log-feedback"));
        yield* logRow("worker-log-feedback", (row) => expect(row?.scores).toEqual({ helpful: 1 }));
      }),
    );

    test(
      "FetchExperimentEvents fetches the experiment's events",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertExperimentEvents?id=worker-fetch-result"));
        const body = yield* call("/FetchExperimentEvents", hasEvent("worker-fetch-result"));
        expectOk(body);
        expect(hasEvent("worker-fetch-result")(body.result)).toBe(true);
      }),
    );

    test(
      "ExperimentFeedback comments on a recorded result",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertExperimentEvents?id=worker-feedback-result"));
        expectOk(yield* call("/ExperimentFeedback?id=worker-feedback-result"));
        yield* experimentRow("worker-feedback-result", (row) =>
          expect(commentsOf(row)).toContain("checked"),
        );
      }),
    );

    test(
      "SummarizeExperiment summarizes the experiment",
      Effect.gen(function* () {
        const body = yield* call("/SummarizeExperiment");
        expectOk(body);
        expect(body.result.experiment_name).toBe(experimentName);
        expect(body.result.experiment_url).toContain("/experiments/");
      }),
      { timeout: 120_000 },
    );

    test(
      "ReadWriteExperiment reads back what it records",
      Effect.gen(function* () {
        const inserted = yield* call("/ReadWriteExperiment/insert?id=worker-rw-result");
        expectOk(inserted);
        expect(inserted.result.row_ids).toEqual(["worker-rw-result"]);
        const body = yield* call("/ReadWriteExperiment", hasEvent("worker-rw-result"));
        expectOk(body);
        expect(hasEvent("worker-rw-result")(body.result)).toBe(true);
      }),
      { timeout: 120_000 },
    );

    test(
      "FetchDatasetEvents fetches the dataset's records",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertDatasetEvents?id=worker-fetch-record"));
        const body = yield* call("/FetchDatasetEvents", hasEvent("worker-fetch-record"));
        expectOk(body);
        expect(hasEvent("worker-fetch-record")(body.result)).toBe(true);
      }),
    );

    test(
      "DatasetFeedback comments on a record",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertDatasetEvents?id=worker-feedback-record"));
        expectOk(yield* call("/DatasetFeedback?id=worker-feedback-record"));
        yield* datasetRow("worker-feedback-record", (row) =>
          expect(commentsOf(row)).toContain("checked"),
        );
      }),
    );

    test(
      "SummarizeDataset counts the dataset's records",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertDatasetEvents?id=worker-summarize-record"));
        const page = yield* call("/FetchDatasetEvents", hasEvent("worker-summarize-record"));
        expectOk(page);
        const records = page.result.events.length;
        // The summary counts a new record a moment after a fetch returns it.
        const body = yield* call(
          "/SummarizeDataset",
          (result) => result.data_summary.total_records === records,
        );
        expectOk(body);
        expect(body.result.data_summary.total_records).toBe(records);
      }),
    );

    test(
      "ReadDataset fetches and summarizes the dataset",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertDatasetEvents?id=worker-read-record"));
        const body = yield* call(
          "/ReadDataset",
          (result) =>
            hasEvent("worker-read-record")(result.page) &&
            result.summary.data_summary.total_records === result.page.events.length,
        );
        expectOk(body);
        expect(hasEvent("worker-read-record")(body.result.page)).toBe(true);
        expect(body.result.summary.data_summary.total_records).toBe(body.result.page.events.length);
      }),
    );

    test(
      "WriteDataset adds a record and feedback",
      Effect.gen(function* () {
        const body = yield* call("/WriteDataset?id=worker-write-record");
        expectOk(body);
        expect(body.result.inserted.row_ids).toEqual(["worker-write-record"]);
        yield* datasetRow("worker-write-record", (row) => {
          expect({ input: row?.input, expected: row?.expected }).toEqual({
            input: "q",
            expected: "a",
          });
          expect(commentsOf(row)).toContain("checked");
        });
      }),
      { timeout: 120_000 },
    );

    test(
      "PreviewDatasetRestore previews restoring the dataset to an earlier version",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertDatasetEvents?id=worker-preview-kept"));
        const page = yield* call("/FetchDatasetEvents", hasEvent("worker-preview-kept"));
        expectOk(page);
        const kept = page.result.events.find((event: any) => event.id === "worker-preview-kept");
        expectOk(yield* call("/InsertDatasetEvents?id=worker-preview-dropped"));
        const body = yield* call(
          `/PreviewDatasetRestore?version=${kept._xact_id}`,
          (result) => result.rows_to_delete > 0,
        );
        expectOk(body);
        expect(body.result).toEqual({ rows_to_restore: 0, rows_to_delete: 1 });
      }),
    );

    test(
      "LaunchEval streams an eval's progress, ending with its summary",
      Effect.gen(function* () {
        const body = yield* call(`/eval/stream?dataset=${datasetId}`);
        expectOk(body);
        expect(body.result.names[0]).toBe("progress_bar_start");
        expect(body.result.names.at(-1)).toBe("summary");
        expect(body.result.last.experimentUrl).toContain("/experiments/");
      }),
      { timeout: 120_000 },
    );

    test(
      "InvokeFunction streams the bound function's result",
      Effect.gen(function* () {
        const body = yield* call("/invoke/stream");
        expectOk(body);
        expect(JSON.parse(body.result)).toEqual({ echo: "streamed" });
      }),
    );

    test(
      "the Worker's account holds only the direct permissions its bindings need",
      Effect.gen(function* () {
        const accountId = yield* hostAccountId;
        expect(yield* grantsOf(accountId)).toEqual(
          [
            `dataset:${datasetId}:read`,
            `dataset:${datasetId}:delete`,
            `dataset:${datasetId}:update`,
            `experiment:${ids.experiment}:read`,
            `experiment:${ids.experiment}:update`,
            `project_log:${ids.project}:read`,
            `project_log:${ids.project}:update`,
            `project:${ids.project}:read`,
            `project:${ids.project}:create:experiment`,
            `ai_secret:${ids.secret}:read`,
            // Braintrust's ACLs know functions as prompts.
            `prompt:${ids.fn}:read`,
          ].sort(),
        );
      }),
      { timeout: 120_000 },
    );

    test(
      "a redeploy keeps the Worker's grants and an ACL added elsewhere",
      Effect.gen(function* () {
        const plan = yield* sharedStack.plan(program);
        expect(
          Object.values(plan.resources)
            .filter(
              (node) => node.resource.Type.startsWith("Braintrust.") && node.action !== "noop",
            )
            .map((node) => `${node.resource.FQN}: ${node.action}`),
        ).toEqual([]);

        // Alchemy revokes only the grants it made, so an ACL added outside it
        // survives the redeploy.
        const accountId = yield* hostAccountId;
        const before = yield* grantsOf(accountId);
        const outside = yield* aclsApi
          .createAcl({
            object_type: "project",
            object_id: ids.project,
            user_id: accountId,
            // No binding grants delete, so this ACL is never one of Alchemy's.
            permission: "delete",
          })
          .pipe(Effect.provide(BraintrustHttp));
        yield* sharedStack.deploy(program, { force: true });
        const after = yield* grantsOf(accountId);
        yield* aclsApi.deleteAcl({ acl_id: outside.id }).pipe(Effect.provide(BraintrustHttp));
        expect(after).toEqual([...before, `project:${ids.project}:delete`].sort());
      }),
      { timeout: 600_000 },
    );

    for (const [binding, route] of [
      ["ProxyCompletions", "/ProxyCompletions"],
      ["ProxyEmbeddings", "/ProxyEmbeddings"],
      ["ProxyAuto", "/ProxyAuto"],
      ["ProxyRequest", "/ProxyRequest"],
    ] as const) {
      test(
        `${binding} calls OpenAI with the bound secret's key`,
        Effect.gen(function* () {
          const body = yield* call(route, reachedOpenAi);
          expectOk(body);
          expect(body.result.tag).toBe("Unauthorized");
        }),
        { timeout: 120_000 },
      );
    }
  },
);

test.provider(
  "removing a binding revokes its grant and keeps the rest",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployWith = (worker: typeof GrantsReadWrite | typeof GrantsRead) =>
        Effect.gen(function* () {
          yield* worker;
          const project = yield* GrantsProject;
          const dataset = yield* GrantsDataset;
          return { projectId: project.projectId, datasetId: dataset.datasetId };
        });

      const { projectId, datasetId } = yield* stack.deploy(deployWith(GrantsReadWrite));
      const accountId = yield* hostAccountOf(stack.plan(deployWith(GrantsReadWrite)));
      expect(yield* grantsOf(accountId)).toEqual(
        [`dataset:${datasetId}:read`, `dataset:${datasetId}:update`].sort(),
      );

      const outside = yield* aclsApi
        .createAcl({
          object_type: "project",
          object_id: projectId,
          user_id: accountId,
          permission: "delete",
        })
        .pipe(Effect.provide(BraintrustHttp));
      yield* stack.deploy(deployWith(GrantsRead));
      const after = yield* grantsOf(accountId);
      yield* aclsApi.deleteAcl({ acl_id: outside.id }).pipe(Effect.provide(BraintrustHttp));
      expect(after).toEqual([`dataset:${datasetId}:read`, `project:${projectId}:delete`].sort());

      yield* stack.destroy();
    }),
  {
    tags: ["provider:braintrust", "provider:cloudflare", "provider:cloudflare:worker", "live"],
    timeout: 600_000,
  },
);
