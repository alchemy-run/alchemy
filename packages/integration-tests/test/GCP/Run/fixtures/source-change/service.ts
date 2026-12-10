import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Cloud Run service whose only change between deploys is
 * the source of an imported module (`marker.ts`), so its props stay
 * identical. Deployed from {@link ../../Service.test.ts}.
 */
export default class SourceChangeService extends GCP.Function<SourceChangeService>()(
  "SourceChangeService",
  { main: import.meta.url, location: "us-central1" },
  Effect.gen(function* () {
    return {
      fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)),
    };
  }),
) {}
