import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Cloud Run Job whose only change between deploys is the
 * source of an imported module (`marker.ts`). Deployed from
 * {@link ../../Job.test.ts}.
 */
export default class SourceChangeJob extends GCP.Run.Job<SourceChangeJob>()(
  "SourceChangeJob",
  { main: import.meta.url, location: "us-central1" },
  Effect.gen(function* () {
    return { run: Effect.log(sourceChangeMarker) };
  }),
) {}
