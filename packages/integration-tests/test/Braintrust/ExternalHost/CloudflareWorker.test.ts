import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as aclsApi from "@distilled.cloud/braintrust/acls";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import BraintrustWorker, { Dataset, Echo, Experiment, Secret } from "./fixtures/worker.ts";

const testOptions = { providers: Layer.mergeAll(Braintrust.providers(), Cloudflare.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "BraintrustExternalHost", import.meta.url);

type Body = { ok: boolean; result?: any; error?: string };

let url: string;
let datasetId: string;
let experimentName: string;
let ids: { project: string; experiment: string; secret: string; fn: string };

// New ACLs and fresh writes take a while to show: retry until the route
// answers `ok` with a result `until` accepts, then report the last answer so a
// real failure shows Braintrust's error.
const call = (route: string, until: (result: any) => boolean = () => true) =>
  HttpClient.get(`${url}${route}`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.timeout("15 seconds"),
    Effect.map((body) => body as Body),
    Effect.flatMap((body) =>
      body?.ok && until(body.result) ? Effect.succeed(body) : Effect.fail(body),
    ),
    Effect.retry({ schedule: Schedule.spaced("6 seconds"), times: 10 }),
    Effect.catch((body) => Effect.succeed(body as Body)),
  );

const hasEvent = (id: string) => (page: { events: { id: string }[] }) =>
  page.events.some((event) => event.id === id);

// The bound OpenAI key is fake, so OpenAI's own 401 proves the proxy used it;
// without it the proxy answers 401 itself with "Braintrust gateway error".
const reachedOpenAi = (result: { tag: string; message: string }) =>
  result.tag === "Unauthorized" && !result.message.includes("Braintrust gateway error");

// A deploy that fails at the Worker has already made its Braintrust objects,
// and its destroy fails at the Worker too, so they leak. Checking the
// Cloudflare credentials first fails the suite before anything is created.
const checkCloudflare = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  yield* accounts
    .getAccount({ accountId })
    .pipe(
      Effect.mapError(
        (error) =>
          new Error(`The Cloudflare credentials can't read account ${accountId}: ${error.message}`),
      ),
    );
}).pipe(Effect.provide(Cloudflare.CloudflareApiLive()));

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

/** The service account the Worker's bindings created, from the stack's state. */
const hostAccountId = sharedStack.plan(program).pipe(
  Effect.map((plan) => {
    const account = Object.values(plan.resources).find(
      (node) => node.resource.Type === "Braintrust.ServiceAccount",
    );
    const id: unknown = account?.state?.attr?.serviceAccountId;
    expect(id).toBeTypeOf("string");
    return id as string;
  }),
);

// Out-of-band calls resolve the same Braintrust credentials the deploy uses.
const BraintrustHttp = Layer.mergeAll(
  Braintrust.BraintrustAuth,
  Braintrust.fromAuthProvider(),
  FetchHttpClient.layer,
);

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

describe(
  "Braintrust bindings on a Cloudflare Worker",
  { tags: ["provider:braintrust", "provider:cloudflare", "provider:cloudflare:worker", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* checkCloudflare;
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

    afterAll(sharedStack.destroy(), { timeout: 600_000 });

    test(
      "ReadWriteProjectLogs fetches the project's logs",
      Effect.gen(function* () {
        expectOk(yield* call("/logs/insert"));
        const body = yield* call("/logs", hasEvent("worker-log"));
        expectOk(body);
        expect(hasEvent("worker-log")(body.result)).toBe(true);
      }),
    );

    test(
      "ReadWriteProjectLogs logs an event",
      Effect.gen(function* () {
        const body = yield* call("/logs/insert");
        expectOk(body);
        expect(body.result.row_ids).toEqual(["worker-log"]);
      }),
    );

    test(
      "ReadExperiment fetches and summarizes the experiment",
      Effect.gen(function* () {
        expectOk(yield* call("/experiment/write"));
        const body = yield* call("/experiment", (result) => hasEvent("worker-result")(result.page));
        expectOk(body);
        expect(hasEvent("worker-result")(body.result.page)).toBe(true);
        expect(body.result.summary.experiment_url).toContain("/experiments/");
      }),
    );

    test(
      "ReadWriteDataset fetches and summarizes the dataset",
      Effect.gen(function* () {
        expectOk(yield* call("/dataset/insert?id=worker-summarized"));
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
      "ReadWriteDataset adds a record",
      Effect.gen(function* () {
        const body = yield* call("/dataset/insert");
        expectOk(body);
        expect(body.result.row_ids).toEqual(["worker-record"]);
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
        const after = yield* call("/dataset");
        const ids = after.result.page.events.map((event: any) => event.id);
        expect(ids).toContain("restore-kept");
        expect(ids).not.toContain("restore-dropped");
      }),
    );

    test(
      "WriteProjectLogs logs an event and feedback",
      Effect.gen(function* () {
        const body = yield* call("/logs/write");
        expectOk(body);
        expect(body.result.inserted.row_ids).toEqual(["worker-write-log"]);
        expect(body.result.feedback.status).toBe("success");
      }),
    );

    test(
      "WriteExperiment records a result and feedback",
      Effect.gen(function* () {
        const body = yield* call("/experiment/write");
        expectOk(body);
        expect(body.result.inserted.row_ids).toEqual(["worker-result"]);
        expect(body.result.feedback.status).toBe("success");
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
        const body = yield* call("/proxy");
        expectOk(body);
        expect(body.result.tag).toBe("Unauthorized");
        // The proxy's own 401 (no usable secret) says "Braintrust gateway error".
        expect(body.result.message).not.toContain("Braintrust gateway error");
      }),
    );

    test(
      "InsertProjectLogs logs an event",
      Effect.gen(function* () {
        const body = yield* call("/InsertProjectLogs?id=worker-insert-log");
        expectOk(body);
        expect(body.result.row_ids).toEqual(["worker-insert-log"]);
      }),
      { timeout: 120_000 },
    );

    test(
      "FetchProjectLogs fetches the project's logs",
      Effect.gen(function* () {
        expectOk(yield* call("/InsertProjectLogs?id=worker-fetch-log"));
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
        const body = yield* call("/ProjectLogFeedback?id=worker-log-feedback");
        expectOk(body);
        expect(body.result.status).toBe("success");
      }),
    );

    test(
      "InsertExperimentEvents records a result",
      Effect.gen(function* () {
        const body = yield* call("/InsertExperimentEvents?id=worker-insert-result");
        expectOk(body);
        expect(body.result.row_ids).toEqual(["worker-insert-result"]);
      }),
      { timeout: 120_000 },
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
        const body = yield* call("/ExperimentFeedback?id=worker-feedback-result");
        expectOk(body);
        expect(body.result.status).toBe("success");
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
        const body = yield* call("/ReadWriteExperiment?id=worker-rw-result", (result) =>
          hasEvent("worker-rw-result")(result.page),
        );
        expectOk(body);
        expect(body.result.inserted.row_ids).toEqual(["worker-rw-result"]);
        expect(hasEvent("worker-rw-result")(body.result.page)).toBe(true);
      }),
      { timeout: 120_000 },
    );

    test(
      "InsertDatasetEvents adds a record",
      Effect.gen(function* () {
        const body = yield* call("/InsertDatasetEvents?id=worker-insert-record");
        expectOk(body);
        expect(body.result.row_ids).toEqual(["worker-insert-record"]);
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
        const body = yield* call("/DatasetFeedback?id=worker-feedback-record");
        expectOk(body);
        expect(body.result.status).toBe("success");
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
        expect(body.result.feedback.status).toBe("success");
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
      "the Worker's account holds only the grants its bindings need",
      Effect.gen(function* () {
        expect(yield* grantsOf(yield* hostAccountId)).toEqual(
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
      "a redeploy keeps the Worker's grants and leaves an ACL added elsewhere",
      Effect.gen(function* () {
        const plan = yield* sharedStack.plan(program);
        expect(
          Object.values(plan.resources)
            .filter(
              (node) => node.resource.Type.startsWith("Braintrust.") && node.action !== "noop",
            )
            .map((node) => `${node.resource.FQN}: ${node.action}`),
        ).toEqual([]);

        const accountId = yield* hostAccountId;
        const before = yield* grantsOf(accountId);
        const added = yield* aclsApi
          .createAcl({
            object_type: "project",
            object_id: ids.project,
            user_id: accountId,
            permission: "update",
          })
          .pipe(Effect.provide(BraintrustHttp));
        yield* sharedStack.deploy(program, { force: true });
        expect(yield* grantsOf(accountId)).toEqual(
          [...before, `project:${ids.project}:update`].sort(),
        );
        yield* aclsApi.deleteAcl({ acl_id: added.id }).pipe(Effect.provide(BraintrustHttp));
      }),
      // The forced redeploy restarts the Worker under the other tests.
      { timeout: 600_000, exclusive: true },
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
          expect(body.result.message).not.toContain("Braintrust gateway error");
        }),
        { timeout: 120_000 },
      );
    }
  },
);
