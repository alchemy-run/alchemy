import { makeDurableObjectEngine } from "alchemy/Workers/DurableObjectEngine";
import { ObjectHost, ObjectState } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { WorkflowEngine } from "effect/workflow";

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
 *   Layer.provideMerge(DBOS.layerDurableObjectEngine()),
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
