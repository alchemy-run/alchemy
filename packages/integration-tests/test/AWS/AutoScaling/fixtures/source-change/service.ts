import * as AWS from "@alchemy.run/aws";
import { amazonLinux2023 } from "@alchemy.run/aws/EC2";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { sourceChangeMarker } from "./marker.ts";

/**
 * A launch template hosting an Effect program whose only change between
 * deploys is the source of an imported module (`marker.ts`). Deployed from
 * {@link ../../LaunchTemplate.test.ts}.
 */
export default class SourceChangeTemplate extends AWS.AutoScaling.LaunchTemplate<SourceChangeTemplate>()(
  "SourceChangeTemplate",
  {
    main: import.meta.url,
    imageId: amazonLinux2023(),
    instanceType: "t3.micro",
  },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text(sourceChangeMarker)) };
  }),
) {}
