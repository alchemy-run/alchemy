import { makeDurableObjectEngine } from "alchemy/Workers/DurableObjectEngine";
import { ObjectHost, ObjectState } from "alchemy/Workers/ObjectHost";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type Workflow, WorkflowEngine } from "effect/workflow";
import { Client } from "./Client.ts";
import { makeEngine, type RemoteEngineOptions } from "./internal/NativeEngine.ts";

export { ActivityStepConfig } from "./internal/Activities.ts";
export { MaxRecoveryAttempts, type RemoteEngineOptions } from "./internal/NativeEngine.ts";

/**
 * Run Effect workflows as native DBOS workflows. Register the workflow Layers
 * before launching DBOS. Each Activity is a DBOS step. The workflow's Effect
 * execution ID is also the DBOS workflow ID.
 *
 * **Example:** Host the workflow in a worker
 * ```typescript
 * const Live = OrdersLive.pipe(Layer.provideMerge(DBOS.Workflows.NativeEngine));
 * await DBOS.runWorker(Live);
 * ```
 *
 * @layer
 * @provides WorkflowEngine
 */
export const NativeEngine = Layer.sync(WorkflowEngine.WorkflowEngine, () => makeEngine());

type Implemented<W> = W extends Workflow.Any ? Workflows.Implemented<W["_tag"]> : never;

/**
 * Start and read the listed workflows from a producer without launching DBOS.
 * For transactional starts, scope this Layer to the open transaction and read
 * the run's result after commit.
 *
 * **Example:** Send orders to a queue served by another process
 * ```typescript
 * const Orders = DBOS.Workflows.layerRemoteEngine({ queueName: "orders" }, FulfillOrder)
 *   .pipe(Layer.provide(DBOS.Client.layer(application)));
 * ```
 *
 * @layer
 * @provides WorkflowEngine
 */
export const layerRemoteEngine = <const W extends readonly [Workflow.Any, ...Workflow.Any[]]>(
  options: RemoteEngineOptions,
  ...workflows: W
): Layer.Layer<WorkflowEngine.WorkflowEngine | Implemented<W[number]>, never, Client> =>
  Layer.merge(
    Layer.effect(
      WorkflowEngine.WorkflowEngine,
      Client.useSync((client) => makeEngine({ client, options })),
    ),
    Workflows.implemented(workflows.map((workflow) => workflow._tag)) as Layer.Layer<
      Implemented<W[number]>
    >,
  );

/**
 * Run Effect workflows on DBOS Durable Objects. Each execution is one object.
 * Its journal and callbacks share a transaction in the DBOS system database.
 * Build the workflow Layers before calling `DBOS.launch()`.
 *
 * **Example:** Register order workflows on a DBOS host
 * ```typescript
 * import * as DBOS from "@alchemy.run/dbos";
 * import * as Layer from "effect/Layer";
 * import { OrdersLive } from "./Orders.ts";
 *
 * const Live = OrdersLive.pipe(
 *   Layer.provideMerge(DBOS.Workflows.layerDurableObjectEngine()),
 *   Layer.provide(DBOS.layerObjectHost("Orders")),
 * );
 * ```
 *
 * @layer
 * @provides WorkflowEngine
 */
export const layerDurableObjectEngine = (): Layer.Layer<
  WorkflowEngine.WorkflowEngine,
  never,
  ObjectHost
> =>
  makeDurableObjectEngine({
    declare: (name, impl) => ObjectHost.use((host) => host.declare(name, Effect.flatten(impl))),
    state: ObjectState,
  });
