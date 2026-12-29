import * as Azure from "@alchemy.run/azure";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Web App whose only change between deploys is the source of an imported module
 * (`marker.ts`). Deployed from {@link ../../WebApp.test.ts}.
 */
export default class SourceChangeWebApp extends Azure.Web.WebApp<SourceChangeWebApp>()(
  "SourceChangeWebApp",
  { main: import.meta.url, location: "westus3", sku: "B1", siteConfig: { alwaysOn: false } },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
