import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Cloud Run sidecar whose only change between deploys is the
 * source of an imported module (`marker.ts`). Deployed from
 * {@link ../../Service.test.ts}.
 */
export default class SourceChangeContainer extends GCP.Run.Container<SourceChangeContainer>()(
  "SourceChangeContainer",
  { main: import.meta.url, port: 3000 },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
