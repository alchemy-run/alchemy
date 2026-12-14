import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { benchBindings, benchProgram } from "./s3-bench.ts";

/** The same bench, whose gateway is `Cloudflare.Workers.SandboxGateway`. */
export default class S3BenchWorker extends AWS.Lambda.Function<S3BenchWorker>()(
  "GatewayS3BenchWorker",
  {
    main: import.meta.filename,
    timeout: Duration.minutes(3),
    memorySize: 2048,
    functionUrl: true,
  },
  benchProgram.pipe(Effect.provide(benchBindings(Cloudflare.Workers.SandboxGateway))),
) {}
