import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Cloud Run worker pool whose only change between deploys is
 * the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../WorkerPool.test.ts}.
 */
export default class SourceChangeWorkers extends GCP.Run.WorkerPool<SourceChangeWorkers>()(
  "SourceChangeWorkers",
  { main: import.meta.url, location: "us-central1", scaling: { manualInstanceCount: 0 } },
  Effect.gen(function* () {
    return { run: Effect.log(sourceChangeMarker) };
  }),
) {}
