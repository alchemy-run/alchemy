import * as Modal from "@alchemy.run/modal";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

const App = Modal.App("SourceChangeApp", {});

/**
 * An Effect program in a Modal sandbox whose only change between deploys is
 * the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../Sandbox.test.ts}.
 */
export default class SourceChangeSandbox extends Modal.Sandbox<SourceChangeSandbox>()(
  "SourceChangeSandbox",
  { main: import.meta.url, app: App },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
