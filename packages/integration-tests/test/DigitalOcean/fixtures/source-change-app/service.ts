import * as DigitalOcean from "@alchemy.run/digitalocean";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

// A team holds one registry; the test holds the registry lock.
const Registry = DigitalOcean.Registry("SourceChangeRegistry", {});

/**
 * An Effect-native App whose only change between deploys is the source of an
 * imported module (`marker.ts`). Deployed from {@link ../../../App.test.ts}.
 */
export default class SourceChangeApp extends DigitalOcean.App<SourceChangeApp>()(
  "SourceChangeApp",
  { main: import.meta.url, registry: Registry, region: "nyc" },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
