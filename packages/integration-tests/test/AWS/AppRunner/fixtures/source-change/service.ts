import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * An Effect-native App Runner service whose only change between deploys is
 * the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../ServicePlatform.test.ts}.
 */
export default class SourceChangeService extends AWS.AppRunner.Service<SourceChangeService>()(
  "SourceChangeService",
  {
    main: import.meta.url,
    port: 3000,
    instanceConfiguration: { cpu: "256", memory: "512" },
    // Docker Hub's `oven/bun` image; the public.ecr.aws default mirror
    // rate-limits anonymous pulls (429) during local builds.
    docker: { base: "oven/bun:1" },
  },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
