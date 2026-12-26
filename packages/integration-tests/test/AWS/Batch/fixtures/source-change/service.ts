import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native Batch job definition whose only change between deploys is
 * the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../JobDefinitionPlatform.test.ts}.
 */
export default class SourceChangeJob extends AWS.Batch.JobDefinition<SourceChangeJob>()(
  "SourceChangeJob",
  {
    main: import.meta.url,
    vcpus: 0.25,
    memory: 512,
    // Docker Hub's `oven/bun` image; the public.ecr.aws default mirror
    // rate-limits anonymous pulls (429) during local builds.
    docker: { base: "oven/bun:1" },
  },
  Effect.gen(function* () {
    return { run: Effect.log(sourceChangeMarker) };
  }),
) {}
