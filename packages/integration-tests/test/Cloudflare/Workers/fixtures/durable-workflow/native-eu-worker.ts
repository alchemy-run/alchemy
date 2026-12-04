import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { app } from "../../../../Workflows/conformance/app.ts";
import { WorkflowsLive } from "../../../../Workflows/conformance/workflows.ts";
import { JournalLive } from "./journal.ts";

/** The conformance workflows on Cloudflare Workflows, its Workflow in the EU jurisdiction. */
export default class EuNativeEngineWorker extends Cloudflare.Worker<EuNativeEngineWorker>()(
  "EuNativeEngineWorker",
  { main: import.meta.url },
  app.pipe(
    Effect.provide(
      WorkflowsLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Cloudflare.Workflows.layerNativeEngine({ jurisdiction: "eu" }),
            JournalLive,
          ),
        ),
      ),
    ),
  ),
) {}
