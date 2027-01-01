import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * The module from #1232: an Effect Workflow and the Effect Worker that starts
 * it. `OutboundLoop.local.test.ts` deploys it through the props-only
 * `Cloudflare.Worker(id, { main })`, which installs no Effect bridges.
 */
export class GuideWorkflow extends Cloudflare.Workflow<GuideWorkflow>()(
  "GuideWorkflow",
  Effect.succeed(
    Effect.fn("GuideWorkflow.run")(function* (input: { value: string }) {
      return yield* Cloudflare.Workflows.task("run", Effect.succeed(input));
    }),
  ),
) {}

export default class AppWorker extends Cloudflare.Worker<AppWorker>()(
  "AppWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const workflow = yield* GuideWorkflow;
    return {
      fetch: Effect.gen(function* () {
        const instance = yield* workflow.create({ id: "repro", params: { value: "test" } });
        return yield* HttpServerResponse.json({ id: instance.id });
      }).pipe(
        // A Workflow handle's expected failures, answered over HTTP.
        Effect.catchTags({
          WorkflowInstanceAlreadyExists: (error) =>
            HttpServerResponse.json({ error: error._tag }, { status: 409 }),
          WorkflowCreationRateLimited: (error) =>
            HttpServerResponse.json({ error: error._tag }, { status: 429 }),
        }),
      ),
    };
  }),
) {}
