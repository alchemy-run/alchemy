import {
  makeDurableObjectEngine,
  provideCallbacks,
  type DurableObjectEngineHost,
} from "alchemy/Workers/DurableObjectEngine";
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { WorkflowEngine } from "effect/workflow";
import { DurableObjectCallbacks } from "../AlarmCallback.ts";
import { DurableObject } from "../DurableObject.ts";
import { DurableObjectState } from "../DurableObjectState.ts";
import type { Worker } from "../Worker.ts";

type Declare = DurableObjectEngineHost<Worker, DurableObjectState>["declare"];

// The inline form of `Workerd.DurableObject` is typed for single-stage
// implementations; the engine declares the two-stage form it runs.
const declare = DurableObject as unknown as (
  ...args: Parameters<Declare>
) => Effect.Effect<
  ReturnType<Declare> extends Effect.Effect<infer N, any, any> ? N : never,
  never,
  Worker
>;

/**
 * An Effect `WorkflowEngine` on Durable Objects: every workflow run is one
 * Durable Object of the Worker the engine is provided to, with its journal
 * in the object's SQLite and its timers on the object's alarm. A run
 * survives its node stopping, because its object moves to another with
 * everything it journaled.
 *
 * Provide it beside the workflow Layers of a Worker, and write the
 * workflows with `effect/workflow` and `alchemy/Workflows`: the same
 * workflows run on Cloudflare, on Lambda durable functions, and here.
 *
 * ### Running Effect workflows
 * **Example:** A workflow, and the Worker that hosts it
 * ```typescript
 * export const Greet = Workflow.make("Greet", {
 *   payload: { id: Schema.String, name: Schema.String },
 *   success: Schema.String,
 *   idempotencyKey: ({ id }) => id,
 * });
 *
 * export const GreetLive = Workflows.layer(
 *   Greet,
 *   Effect.gen(function* () {
 *     return Effect.fn(function* ({ name }) {
 *       return yield* Activity.make({
 *         name: "greet",
 *         success: Schema.String,
 *         execute: Effect.succeed(`hello ${name}`),
 *       });
 *     });
 *   }),
 * );
 *
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const greet = yield* Workflows.RunWorkflow(Greet);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const run = yield* greet.start({ id: "g-1", name: "sam" });
 *         return yield* HttpServerResponse.json({ status: yield* run.status });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       GreetLive.pipe(Layer.provideMerge(Workerd.Workflows.layerDurableObjectEngine())),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * @layer
 * @provides WorkflowEngine
 * @product Workflows
 */
export const layerDurableObjectEngine = (): Layer.Layer<
  WorkflowEngine.WorkflowEngine,
  never,
  Worker
> => engine;

// One Layer, so providing the engine in several places builds one engine.
const engine: Layer.Layer<WorkflowEngine.WorkflowEngine, never, Worker> = makeDurableObjectEngine({
  declare: (name, impl) => declare(name, provideCallbacks(impl, DurableObjectCallbacks) as never),
  state: DurableObjectState,
});
