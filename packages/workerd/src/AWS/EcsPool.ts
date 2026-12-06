import * as ECS from "@alchemy.run/aws/ECS";
import type * as AWS from "@alchemy.run/aws/Providers";
import * as SecretsManager from "@alchemy.run/aws/SecretsManager";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";
import {
  bucketStatements,
  declareIngress,
  declareRoute,
  isS3,
  secretString,
  type Ingress,
  type PoolNetwork,
} from "./internal/Ingress.ts";

/** The VPC a pool's nodes run in. */
export type EcsPoolNetwork = PoolNetwork;

/** The VPC a pool's tasks run in. */
export interface EcsPoolOptions extends PoolSettings {
  /**
   * Number of tasks. Each is one workerd instance: it runs JavaScript on
   * one thread, so more tasks use more cores.
   * @default 2
   */
  replicas?: number;
  /**
   * CPU units for each task (1024 is one vCPU).
   * @default 512
   */
  cpu?: number;
  /**
   * Memory for each task, in MiB.
   * @default 1024
   */
  memory?: number;
  /** @default "X86_64" */
  architecture?: "X86_64" | "ARM64";
  /**
   * The VPC the tasks run in.
   * @default a VPC of the pool's own, with public subnets in two zones
   */
  network?: EcsPoolNetwork | Effect.Effect<EcsPoolNetwork, never, AWS.Providers>;
  /**
   * Whether the load balancer has a public address, or is reachable only
   * from inside the VPC.
   * @default "internet-facing"
   */
  scheme?: "internet-facing" | "internal";
  /**
   * The addresses the load balancer admits.
   * @default every address
   */
  ingressCidr?: string;
}

/**
 * Run a workerd pool on ECS Fargate: an ECS service whose tasks are the
 * pool's nodes, each serving every Worker given the pool, behind a Network
 * Load Balancer with one listener for each Worker. The tasks form a
 * cluster through the pool's S3 bucket and reach each other on port 7000,
 * which their security group admits only from itself.
 *
 * The tasks reach the bucket as their task role, which the pool grants it:
 * no access key exists. The cluster's key and the Workers' secrets are kept
 * in a Secrets Manager secret of the pool's own, which the task definition
 * names and ECS reads into each task as it starts.
 *
 * The pool is given its bucket as a Layer: `WorkerdAWS.S3Bucket` declares
 * one.
 *
 * ### Running Workers on ECS
 * **Example:** Three tasks in a VPC of the pool's own
 * ```typescript
 * export const Bucket = WorkerdAWS.S3Bucket("State");
 *
 * export const Default = WorkerdAWS.EcsPool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** In your own VPC, behind an internal load balancer
 * ```typescript
 * export const Default = WorkerdAWS.EcsPool("Default", {
 *   network: {
 *     vpcId: network.vpcId,
 *     subnetIds: network.privateSubnetIds,
 *     assignPublicIp: false,
 *   },
 *   scheme: "internal",
 *   cpu: 1024,
 *   memory: 2048,
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product AWS
 */
export const EcsPool = (
  id: string,
  options: EcsPoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | AWS.Providers> =>
  makePoolLayer<Providers | AWS.Providers, Ingress>({
    label: "WorkerdAWS.EcsPool",
    id,
    settings: options,
    // A load balancer's name is at most 32 characters.
    nameLength: 32,
    ingress: () => declareIngress(id, options),
    // One target group and one listener for each Worker's port.
    url: (ingress, socket) => declareRoute(id, ingress, socket, "ip"),
    nodes: ({
      ingress,
      bucket,
      program,
      environment,
      secrets,
      sockets,
      clusterPort,
      stopGracePeriod,
    }) =>
      Effect.gen(function* () {
        const cluster = yield* ECS.Cluster(`${id}Cluster`, {});
        // One secret for the node: the launcher spreads it into the
        // environment workerd reads.
        const secret = yield* SecretsManager.Secret(`${id}Secrets`, {
          secretString: secretString(secrets),
        });
        const service = yield* ECS.Service(`${id}Pool`, {
          cluster,
          context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
          container: {
            name: "workerd",
            portMappings: sockets.pipe(
              Output.map((all) => [
                { containerPort: clusterPort, hostPort: clusterPort, protocol: "tcp" },
                ...all.map((socket) => ({
                  containerPort: socket.port,
                  hostPort: socket.port,
                  protocol: "tcp",
                })),
              ]),
            ),
            // workerd hands its objects to the other tasks before it exits.
            stopTimeout: stopGracePeriod,
          } as never,
          desiredCount: options.replicas ?? 2,
          cpu: options.cpu ?? 512,
          memory: options.memory ?? 1024,
          runtimePlatform: {
            cpuArchitecture: options.architecture ?? "X86_64",
            operatingSystemFamily: "LINUX",
          },
          vpcId: ingress.network.vpcId as string,
          subnets: [...ingress.network.subnetIds] as string[],
          securityGroups: [ingress.nodes.groupId as unknown as string],
          assignPublicIp: ingress.network.assignPublicIp ?? true,
          loadBalancers: sockets.pipe(
            Output.map((all) =>
              all.map((socket) => ({
                targetGroupArn: socket.route.targetGroupArn!,
                containerName: "workerd",
                containerPort: socket.port,
              })),
            ),
          ) as never,
          env: environment as unknown as Record<string, string>,
          secrets: {
            // Pinned to the version deployed: a new value is a new
            // reference, so the tasks restart with it.
            WORKERD_SECRETS: Output.all(secret.secretArn, secret.versionId).pipe(
              Output.map(([arn, version]) => (version === undefined ? arn : `${arn}:::${version}`)),
            ) as unknown as string,
          },
        });
        // The tasks reach the bucket as their role: no key is created.
        if (isS3(bucket)) {
          yield* service.bind`ClusterBucket`({ policyStatements: bucketStatements(bucket) });
        }
        return service.serviceArn;
      }),
  });
