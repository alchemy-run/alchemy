import * as Azure from "@alchemy.run/azure";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native container group whose only change between deploys is the source of an imported module
 * (`marker.ts`). Deployed from {@link ../../ContainerGroup.test.ts}.
 */
export default class SourceChangeContainer extends Azure.ContainerInstance.ContainerGroup<SourceChangeContainer>()(
  "SourceChangeContainer",
  { main: import.meta.url, cpu: 0.5, memoryInGB: 1 },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
