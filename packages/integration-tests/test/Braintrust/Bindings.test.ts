import * as Braintrust from "@alchemy.run/braintrust";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Functions from "@distilled.cloud/braintrust/functions";
import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Projects from "@distilled.cloud/braintrust/projects";
import * as ServiceTokens from "@distilled.cloud/braintrust/service_tokens";
import * as Workers from "@distilled.cloud/cloudflare/workers";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import Worker, {
  AccessToken,
  Dataset,
  Experiment,
  Fn,
  Project,
} from "./fixtures/bindings-worker.ts";
import { logLevel } from "./helpers.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Braintrust.providers(), Cloudflare.providers()),
});

class WorkerHttpError extends Data.TaggedError("WorkerHttpError")<{
  path: string;
  status: number;
  body: string;
}> {
  get message() {
    return `Worker ${this.path} returned HTTP ${this.status}: ${this.body}`;
  }
}

const fixture = Effect.gen(function* () {
  const worker = yield* Worker;
  const project = yield* Project;
  const dataset = yield* Dataset;
  const experiment = yield* Experiment;
  const fn = yield* Fn;
  const token = yield* AccessToken;
  return { worker, project, dataset, experiment, fn, token: token.text };
});

const request = <A>(base: string, token: Redacted.Redacted<string>, path: string) =>
  HttpClient.execute(
    HttpClientRequest.get(`${base.replace(/\/+$/, "")}${path}`).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(token)}`),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? Effect.map(response.json, (value) => value as A)
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new WorkerHttpError({ path, status: response.status, body })),
          ),
    ),
  );

test.provider(
  "Braintrust bindings run inside a deployed Worker and survive redeployment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* Effect.gen(function* () {
        const deployed = yield* stack.deploy(fixture);
        // GET by ID returns an ambiguous 400 after deletion. Verify the same
        // filtered list before and after destroy without swallowing BadRequest.
        const findFunction = () => Functions.getFunction({ ids: deployed.fn.id });
        expect((yield* findFunction()).objects.map((fn) => fn.id)).toEqual([deployed.fn.id]);
        const accountId = process.env.BRAINTRUST_TEST_SERVICE_ACCOUNT_ID;
        const hostTokens = () =>
          ServiceTokens.getServiceToken({ service_token_name: "BraintrustBindingWorker" }).pipe(
            Effect.map(({ objects }) =>
              objects.filter((t) => t.service_account_id === accountId).map((t) => t.id),
            ),
          );
        const minted = accountId ? yield* hostTokens() : [];
        if (accountId) expect(minted).toHaveLength(1);
        const base = deployed.worker.url!;
        // A fresh or redeployed workers.dev script can answer 404 from an edge it has not reached yet.
        const call = <A>(path: string) =>
          request<A>(base, deployed.token, path).pipe(
            Effect.retry({
              while: (error) => error._tag === "WorkerHttpError" && error.status === 404,
              schedule: Schedule.spaced("1 second"),
              times: 8,
            }),
          );
        const ready = yield* call<{ ready: boolean }>("/ready").pipe(
          Effect.retry({
            schedule: Schedule.spaced("2 seconds"),
            times: 8,
          }),
        );
        expect(ready).toEqual({ ready: true });
        const unauthorized = yield* HttpClient.get(
          `${base.replace(/\/+$/, "")}/dataset/insert`,
        ).pipe(
          Effect.repeat({
            until: (response) => response.status === 401,
            schedule: Schedule.spaced("1 second"),
            times: 8,
          }),
        );
        expect(unauthorized.status).toBe(401);

        const inserted = yield* call<Datasets.InsertEventsResponse>("/dataset/insert");
        expect(inserted.row_ids).toEqual(["worker-dataset-row"]);
        // A dataset read can trail the insert it follows.
        const first = yield* call<Datasets.FetchDatasetEventsResponse>("/dataset/fetch").pipe(
          Effect.repeat({
            until: ({ events }) => events.some((event) => event.id === "worker-dataset-row"),
            schedule: Schedule.spaced("1 second"),
            times: 10,
          }),
        );
        expect(first.events).toContainEqual(
          expect.objectContaining({ id: "worker-dataset-row", input: "2+2", expected: "4" }),
        );
        const version = first.events.find((event) => event.id === "worker-dataset-row")!._xact_id;
        expect(version).toBeTruthy();
        expect(yield* call("/dataset/feedback")).toEqual({ status: "success" });
        expect(yield* call("/dataset/summarize")).toMatchObject({ dataset_name: "Worker dataset" });

        const redeployed = yield* stack.deploy(fixture);
        if (accountId) expect(yield* hostTokens()).toEqual(minted);
        expect(redeployed.worker.workerName).toBe(deployed.worker.workerName);
        expect(redeployed.dataset.id).toBe(deployed.dataset.id);
        expect(yield* call("/ready")).toEqual({ ready: true });
        yield* call("/dataset/change");
        const changed = yield* Datasets.createDatasetFetch({ dataset_id: deployed.dataset.id });
        expect(changed.events).toContainEqual(
          expect.objectContaining({ id: "worker-dataset-row", expected: "5" }),
        );
        const preview = yield* call<Datasets.DatasetRestorePreviewResponse>(
          `/dataset/preview-restore?version=${encodeURIComponent(version)}`,
        );
        expect(preview).toMatchObject({ rows_to_restore: 1, rows_to_delete: 0 });
        const restored = yield* call<Datasets.DatasetRestoreResponse>(
          `/dataset/restore?version=${encodeURIComponent(version)}`,
        );
        expect(restored).toMatchObject({ rows_restored: 1, rows_deleted: 0 });
        const restoredRows = yield* Datasets.createDatasetFetch({
          dataset_id: deployed.dataset.id,
        });
        expect(restoredRows.events).toContainEqual(
          expect.objectContaining({ id: "worker-dataset-row", expected: "4" }),
        );

        expect(yield* call("/experiment/insert")).toEqual({ row_ids: ["worker-experiment-row"] });
        expect(yield* call("/experiment/feedback")).toEqual({ status: "success" });
        const expRows = yield* call<Experiments.FetchExperimentEventsResponse>("/experiment/fetch");
        expect(expRows.events).toContainEqual(
          expect.objectContaining({ id: "worker-experiment-row", output: "4" }),
        );
        expect(yield* call("/experiment/summarize")).toMatchObject({
          experiment_name: "Worker experiment",
        });
        const verifiedExp = yield* Experiments.createExperimentFetch({
          experiment_id: deployed.experiment.id,
        });
        expect(verifiedExp.events).toContainEqual(
          expect.objectContaining({
            id: "worker-experiment-row",
            scores: { exact: 1, quality: 1 },
          }),
        );

        expect(yield* call("/logs/insert")).toEqual({ row_ids: ["worker-log-row"] });
        expect(yield* call("/logs/feedback")).toEqual({ status: "success" });
        const logs = yield* call<Logs.FetchProjectLogsEventsResponse>("/logs/fetch");
        expect(logs.events).toContainEqual(
          expect.objectContaining({ id: "worker-log-row", output: "pong" }),
        );
        const cross = yield* call<{ project_logs: Record<string, Datasets.InsertEventsResponse> }>(
          "/cross-object/insert",
        );
        expect(cross.project_logs[deployed.project.id]?.row_ids).toEqual(["worker-cross-row"]);
        const verifiedLogs = yield* Logs.createProjectLogFetch({
          project_id: deployed.project.id,
          limit: 10,
        }).pipe(
          Effect.repeat({
            until: (result) => result.events.some((event) => event.id === "worker-cross-row"),
            schedule: Schedule.spaced("500 millis"),
            times: 8,
          }),
        );
        expect(verifiedLogs.events).toContainEqual(
          expect.objectContaining({ id: "worker-cross-row", output: "cross-pong" }),
        );

        yield* stack.destroy();
        expect(
          yield* Datasets.getDatasetByDatasetId({ dataset_id: deployed.dataset.id }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
        expect(
          yield* Experiments.getExperimentByExperimentId({
            experiment_id: deployed.experiment.id,
          }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
        expect((yield* findFunction()).objects).toHaveLength(0);
        if (accountId) expect(yield* hostTokens()).toHaveLength(0);
        expect(
          yield* Projects.getProjectByProjectId({ project_id: deployed.project.id }).pipe(
            Effect.as(false),
            Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.succeed(true)),
          ),
        ).toBe(true);
        expect(
          yield* Workers.getLegacyScriptSettings({
            accountId: deployed.worker.accountId,
            scriptName: deployed.worker.workerName,
          }).pipe(
            Effect.as(false),
            Effect.catchTag("WorkerNotFound", () => Effect.succeed(true)),
          ),
        ).toBe(true);
      }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)));
    }).pipe(logLevel),
  {
    tags: [
      "provider:braintrust",
      "provider:braintrust:bindings",
      "provider:cloudflare:worker",
      "live",
    ],
    timeout: 120_000,
  },
);
