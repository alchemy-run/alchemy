import {
  ActivityStepConfig,
  makeNativeEngine,
  withStepConfig,
} from "alchemy/Workers/Workerd/NativeWorkflowEngine";
import type * as Layer from "effect/Layer";
import type { WorkflowEngine } from "effect/workflow";
import type { Worker } from "../Workers/Worker.ts";
import { Workflow } from "./Workflow.ts";

export { ActivityStepConfig, withStepConfig };

/**
 * Run Effect workflows on Cloudflare Workflows. One Cloudflare Workflow class,
 * `NativeEngine`, runs every workflow the Worker implements; each execution is
 * one instance, named after the workflow and its execution id.
 *
 * Steps run with `step.do`, so a finished step is replayed rather than run
 * again. `DurableClock.sleep` is `step.sleep`, and `DurableDeferred.await`
 * waits for an event that a run's `signal` sends.
 *
 * ### Running workflows on Cloudflare Workflows
 * **Example:** Provide the engine to a Worker
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Workflows from "alchemy/Workflows";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class AppWorker extends Cloudflare.Worker<AppWorker>()(
 *   "AppWorker",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const welcome = yield* Workflows.RunWorkflow(SendWelcome);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const run = yield* welcome.start({ userId: "u-1" });
 *         return HttpServerResponse.text(run.executionId);
 *       }),
 *     };
 *   }).pipe(
 *     Effect.provide(SendWelcomeLive.pipe(Layer.provideMerge(Cloudflare.Workflows.NativeEngine))),
 *   ),
 * ) {}
 * ```
 *
 * ### Configuring an Activity's step
 * **Example:** Raise the step timeout and set native retries
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Schema from "effect/Schema";
 * import { Activity } from "effect/workflow";
 *
 * // Cloudflare stops a step after 10 minutes unless its config says otherwise.
 * const encode = Activity.make({
 *   name: "encode",
 *   success: Schema.String,
 *   execute: transcode(input),
 * }).pipe(
 *   Cloudflare.Workflows.withStepConfig({
 *     timeout: "16 minutes",
 *     retries: { limit: 6, delay: "15 seconds", backoff: "exponential" },
 *   }),
 * );
 * ```
 *
 * @layer
 * @provides WorkflowEngine
 * @product Workflows
 */
export const NativeEngine: Layer.Layer<WorkflowEngine.WorkflowEngine, never, Worker> =
  makeNativeEngine(Workflow as never);
