import * as AWS from "@alchemy.run/aws";
import * as Fly from "@alchemy.run/fly";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { benchBindings, benchProgram } from "./s3-bench.ts";

/**
 * The same bench, whose gateway is a Fly Service: a performance Machine with
 * 1 CPU and 2 GB (the ECS bench's size) in San Jose, the Fly Region nearest
 * the bucket's.
 */
export default class S3BenchFly extends AWS.Lambda.Function<S3BenchFly>()(
  "GatewayS3BenchFly",
  {
    main: import.meta.filename,
    timeout: Duration.minutes(3),
    memorySize: 2048,
    functionUrl: true,
  },
  benchProgram.pipe(
    Effect.provide(
      benchBindings(
        Fly.SandboxGateway({
          region: "sjc",
          guest: { cpuKind: "performance", cpus: 1, memoryMb: 2048 },
        }),
      ),
    ),
  ),
) {}
