import * as Azure from "@alchemy.run/azure";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Container Apps Job whose only change between deploys is the source of an imported module
 * (`marker.ts`). It runs in the suite's managed environment,
 * passed as `SOURCE_CHANGE_ENVIRONMENT_ID`. Deployed from {@link ../../Job.test.ts}.
 */
export default class SourceChangeJob extends Azure.ContainerApps.Job<SourceChangeJob>()(
  "SourceChangeJob",
  {
    main: import.meta.url,
    location: "westus3",
    environmentId: Config.String("SOURCE_CHANGE_ENVIRONMENT_ID"),
    cpu: 0.25,
    memory: "0.5Gi",
    configuration: { triggerType: "Manual", replicaTimeout: 300, replicaRetryLimit: 0 },
  },
  Effect.gen(function* () {
    return { run: Effect.log(sourceChangeMarker) };
  }),
) {}
