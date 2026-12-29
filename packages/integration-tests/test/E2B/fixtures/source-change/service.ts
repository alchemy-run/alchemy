import * as E2B from "@alchemy.run/e2b";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * A template running an Effect program whose only change between deploys is
 * the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../Template.test.ts}.
 */
export default class SourceChangeTemplate extends E2B.Template<SourceChangeTemplate>()(
  "SourceChangeTemplate",
  { main: import.meta.url, port: 3000 },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
