import * as Azure from "@alchemy.run/azure";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Container App whose only change between deploys is the source of an imported module
 * (`marker.ts`). It runs in the suite's managed environment,
 * passed as `SOURCE_CHANGE_ENVIRONMENT_ID`. Deployed from {@link ../../ContainerApp.test.ts}.
 */
export default class SourceChangeApp extends Azure.ContainerApps.ContainerApp<SourceChangeApp>()(
  "SourceChangeApp",
  {
    main: import.meta.url,
    location: "westus2",
    environmentId: Config.String("SOURCE_CHANGE_ENVIRONMENT_ID"),
    cpu: 0.25,
    memory: "0.5Gi",
  },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
