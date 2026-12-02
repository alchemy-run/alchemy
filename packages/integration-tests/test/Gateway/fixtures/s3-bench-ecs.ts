import * as AWS from "@alchemy.run/aws";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { benchBindings, benchProgram } from "./s3-bench.ts";

export const BenchCluster = AWS.ECS.Cluster("GatewayBenchCluster", {});

/**
 * The same bench, whose gateway is an ECS Service: a Fargate task in the
 * default VPC, behind its own load balancer.
 */
export default class S3BenchEcs extends AWS.Lambda.Function<S3BenchEcs>()(
  "GatewayS3BenchEcs",
  {
    main: import.meta.filename,
    timeout: Duration.minutes(3),
    memorySize: 2048,
    functionUrl: true,
  },
  benchProgram.pipe(
    Effect.provide(
      benchBindings(
        AWS.ECS.SandboxGateway(
          BenchCluster.pipe(
            Effect.map((cluster) => ({
              cluster,
              port: 3000,
              cpu: 1024,
              memory: 2048,
              desiredCount: 1,
              loadBalancer: true,
            })),
          ),
        ),
      ),
    ),
  ),
) {}
