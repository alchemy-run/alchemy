import * as DigitalOcean from "@alchemy.run/digitalocean";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

const Namespace = DigitalOcean.Functions.Namespace("SourceChangeFns", { region: "nyc1" });

/**
 * An Effect-native function whose only change between deploys is the source
 * of an imported module (`marker.ts`). Deployed from
 * {@link ../../Function.test.ts}.
 */
export default class SourceChangeFunction extends DigitalOcean.Functions.Function<SourceChangeFunction>()(
  "SourceChangeFunction",
  { main: import.meta.url, namespace: Namespace },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
