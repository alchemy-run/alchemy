import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schedule from "effect/Schedule";
import BurstWorkflow from "./burst-workflow.ts";
import TestWorkflow from "./test-workflow.ts";

export default class WorkflowTestWorker extends Cloudflare.Worker<WorkflowTestWorker>()(
  "WorkflowTestWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const workflow = yield* TestWorkflow;
    const burst = yield* BurstWorkflow;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;

        if (request.url.startsWith("/workflow/start/")) {
          const value = request.url.split("/workflow/start/")[1] ?? "world";
          const instance = yield* workflow.create({ params: { value } });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        if (request.url.startsWith("/workflow/wait/")) {
          const value = request.url.split("/workflow/wait/")[1] ?? "world";
          const instance = yield* workflow.create({
            params: { value, wait: true },
          });
          return yield* HttpServerResponse.json({ instanceId: instance.id });
        }

        if (request.url.startsWith("/workflow/send/")) {
          const [, rest = ""] = request.url.split("/workflow/send/");
          const [instanceId = "", message = "received"] = rest.split("/");
          const instance = yield* workflow.get(instanceId);
          yield* instance.sendEvent({
            type: "test-event",
            payload: { message },
          });
          return yield* HttpServerResponse.json({ ok: true });
        }

        // An id in use, a missing instance and a batch's per-instance errors
        // are typed outcomes, never defects.
        if (request.url.startsWith("/workflow/outcomes/")) {
          const id = request.url.split("/workflow/outcomes/")[1] ?? "";
          // A fresh id: the first create can't collide.
          yield* workflow.create({ id, params: { value: "outcomes" } }).pipe(Effect.orDie);
          const again = yield* workflow.create({ id, params: { value: "outcomes" } }).pipe(
            Effect.as("created"),
            Effect.catchTag("WorkflowInstanceAlreadyExists", (error) => Effect.succeed(error._tag)),
          );
          const missing = yield* workflow.get(`${id}-missing`).pipe(
            Effect.as("found"),
            Effect.catchTag("WorkflowInstanceNotFound", (error) => Effect.succeed(error._tag)),
          );
          const batch = yield* workflow.createBatch({
            instances: [
              { id, params: { value: "outcomes" } },
              { id: `${id}-batch`, params: { value: "outcomes" } },
            ],
          });
          // Terminating a finished instance, and reading a deleted one.
          const stopped = yield* workflow
            .create({ id: `${id}-stopped`, params: { value: "outcomes" } })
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

        // Three batches of 100 at once, above 100 starts a second, on a
        // Workflow of their own.
        if (request.url.startsWith("/workflow/burst/")) {
          const id = request.url.split("/workflow/burst/")[1] ?? "";
          const outcomes = yield* Effect.forEach(
            [0, 1, 2],
            (k) =>
              burst
                .createBatch({
                  instances: Array.from({ length: 100 }, (_, i) => ({ id: `${id}-${k}-${i}` })),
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
  }),
) {}
