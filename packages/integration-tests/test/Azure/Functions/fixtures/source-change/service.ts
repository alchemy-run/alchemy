import * as Azure from "@alchemy.run/azure";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Azure Function whose only change between deploys is the source of an imported module
 * (`marker.ts`). Deployed from {@link ../../Function.test.ts}.
 */
export default class SourceChangeFunction extends Azure.Functions.Function<SourceChangeFunction>()(
  "SourceChangeFunction",
  { main: import.meta.url },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
