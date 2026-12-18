import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../Workflows/conformance/app.ts";
import { WorkflowsLive } from "../../../Workflows/conformance/workflows.ts";
import { JournalLive } from "./journal.ts";
import { Pool } from "./pool.ts";

/** The conformance workflows on the Durable Object engine, on a workerd pool. */
export default class WorkflowWorker extends Workerd.Worker<WorkflowWorker>()(
  "WorkflowWorker",
  { main: import.meta.url },
  app.pipe(
    Effect.provide(
      WorkflowsLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(Workerd.Workflows.layerDurableObjectEngine(), JournalLive),
        ),
        Layer.provideMerge(Pool),
      ),
    ),
  ),
) {}
