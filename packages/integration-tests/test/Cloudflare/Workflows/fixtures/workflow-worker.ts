import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import LocalTestWorkflow, {
  failureScenarios,
  rollbackConfigs,
  RollbackResults,
} from "./test-workflow.ts";

/** Exposes workflow creation, status, and persisted rollback results over HTTP. */
export default class WorkflowLocalWorker extends Cloudflare.Worker<WorkflowLocalWorker>()(
  "WorkflowLocalWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const workflow = yield* LocalTestWorkflow;
    const bucket = yield* RollbackResults;
    const results = yield* Cloudflare.R2.ReadWriteBucket(bucket);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;

        if (request.url === "/workflow/probe") {
          const instance = yield* workflow.create({
            params: { value: "", ready: true },
          });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        if (request.url.startsWith("/workflow/start/")) {
          const value = request.url.split("/workflow/start/")[1] ?? "world";
          const instance = yield* workflow.create({ params: { value } });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        const scenario = failureScenarios.find(
          (name) => request.url === `/workflow/scenario/${name}`,
        );
        if (scenario) {
          const instance = yield* workflow.create({
            params: { value: "reserved", scenario },
          });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        if (request.url.startsWith("/workflow/record/")) {
          const key = request.url.split("/workflow/record/")[1] ?? "";
          const object = yield* results.get(key).pipe(Effect.orDie);
          return yield* HttpServerResponse.json(
            object ? yield* object.json().pipe(Effect.orDie) : null,
          );
        }

        if (request.url === "/workflow/rollback") {
          const instance = yield* workflow.create({
            params: { value: "reserved", rollback: true },
          });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        if (request.url.startsWith("/workflow/rollback-result/")) {
          const instanceId = request.url.split("/workflow/rollback-result/")[1];
          const records = yield* Effect.forEach(Object.keys(rollbackConfigs), (name) =>
            Effect.gen(function* () {
              const object = yield* results.get(`${instanceId}/${name}`);
              return object ? yield* object.json() : null;
            }),
          ).pipe(Effect.orDie);
          return yield* HttpServerResponse.json(records);
        }

        // An id in use, a missing instance and a batch's per-instance errors
        // are typed outcomes, never defects.
        if (request.url.startsWith("/workflow/outcomes/")) {
          const id = request.url.split("/workflow/outcomes/")[1] ?? "";
          // A fresh id: the first create can't collide.
          yield* workflow.create({ id, params: { value: "", ready: true } }).pipe(Effect.orDie);
          const again = yield* workflow.create({ id, params: { value: "", ready: true } }).pipe(
            Effect.as("created"),
            Effect.catchTag("WorkflowInstanceAlreadyExists", (error) => Effect.succeed(error._tag)),
          );
          const missing = yield* workflow.get(`${id}-missing`).pipe(
            Effect.as("found"),
            Effect.catchTag("WorkflowInstanceNotFound", (error) => Effect.succeed(error._tag)),
          );
          const batch = yield* workflow.createBatch({
            instances: [
              { id, params: { value: "", ready: true } },
              { id: `${id}-batch`, params: { value: "", ready: true } },
            ],
          });
          // Terminating a finished instance, and reading a deleted one.
          const stopped = yield* workflow
            .create({ id: `${id}-stopped`, params: { value: "", ready: true } })
            .pipe(Effect.orDie);
          // Terminate until it reports it has finished.
          const terminateAgain = yield* stopped.terminate().pipe(
            Effect.as("terminated"),
            Effect.catchTag("WorkflowInstanceCannotTerminate", (error) =>
              Effect.succeed(error._tag),
            ),
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (outcome) => outcome === "WorkflowInstanceCannotTerminate",
              times: 20,
            }),
          );
          yield* stopped.delete().pipe(Effect.orDie);
          const afterDelete = yield* stopped.status().pipe(
            Effect.map((status) => status.status),
            Effect.catchTag("WorkflowInstanceNotFound", (error) => Effect.succeed(error._tag)),
          );
          return yield* HttpServerResponse.json({
            again,
            missing,
            created: batch.created.map((instance) => instance.id),
            errors: batch.errors.map(({ index, code }) => ({ index, code })),
            terminateAgain,
            afterDelete,
          });
        }

        // Three batches of 100 at once: above 100 starts a second per Workflow.
        if (request.url.startsWith("/workflow/burst/")) {
          const id = request.url.split("/workflow/burst/")[1] ?? "";
          const outcomes = yield* Effect.forEach(
            [0, 1, 2],
            (k) =>
              workflow
                .createBatch({
                  instances: Array.from({ length: 100 }, (_, i) => ({
                    id: `${id}-${k}-${i}`,
                    params: { value: "", ready: true },
                  })),
                })
                .pipe(
                  Effect.as("created"),
                  Effect.catchTag("WorkflowCreationRateLimited", (error) =>
                    Effect.succeed(error._tag),
                  ),
                ),
            { concurrency: "unbounded" },
          );
          return yield* HttpServerResponse.json({ outcomes });
        }

        if (request.url.startsWith("/workflow/status/")) {
          const instanceId = request.url.split("/workflow/status/")[1] ?? "";
          const instance = yield* workflow.get(instanceId);
          const status = yield* instance.status();
          return yield* HttpServerResponse.json(status);
        }

        if (request.url.startsWith("/workflow/events/")) {
          const instance = yield* workflow
            .get(request.url.split("/workflow/events/")[1]!)
            .pipe(Effect.orDie);
          const events = yield* instance
            .subscribe({ filter: ["workflow_queued"] })
            .pipe(Stream.take(1), Stream.runCollect);
          return yield* HttpServerResponse.json(events);
        }
        if (request.url.startsWith("/workflow/delete/")) {
          const instance = yield* workflow
            .get(request.url.split("/workflow/delete/")[1]!)
            .pipe(Effect.orDie);
          yield* instance.delete();
          // A second deletion should report the now-missing instance as an error.
          return yield* HttpServerResponse.json(yield* workflow.deleteBatch([instance.id]));
        }
        if (request.url.startsWith("/workflow/delete-batch/")) {
          const id = request.url.split("/workflow/delete-batch/")[1]!;
          return yield* HttpServerResponse.json(
            yield* workflow.deleteBatch([id, "missing-instance"]),
          );
        }

        return HttpServerResponse.text("ok");
      }).pipe(
        // A Workflow handle's expected failures, answered over HTTP.
        Effect.catchTags({
          WorkflowInstanceNotFound: (error) =>
            HttpServerResponse.json({ error: error._tag }, { status: 404 }),
          WorkflowCreationRateLimited: (error) =>
            HttpServerResponse.json({ error: error._tag }, { status: 429 }),
        }),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.R2.ReadWriteBucketBinding)),
) {}
