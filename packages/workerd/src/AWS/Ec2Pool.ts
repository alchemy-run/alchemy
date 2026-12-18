import * as EC2 from "@alchemy.run/aws/EC2";
import * as ELBv2 from "@alchemy.run/aws/ELBv2";
import type * as AWS from "@alchemy.run/aws/Providers";
import * as SecretsManager from "@alchemy.run/aws/SecretsManager";
import type { Input } from "alchemy/Input";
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

export interface Ec2PoolOptions extends PoolSettings {
  /**
   * Number of nodes. Each is one EC2 instance running one workerd
   * instance: it runs JavaScript on one thread, so more instances use
   * more cores, and a larger instance type does not.
   * @default 2
   */
  replicas?: number;
  /**
   * Instance type of each node.
   * @default "t3.small"
   */
  instanceType?: string;
  /**
   * The VPC and subnets the instances run in.
   * @default a VPC of the pool's own, with public subnets in two zones
   */
  network?: PoolNetwork | Effect.Effect<PoolNetwork, never, AWS.Providers>;
  /**
   * Whether the load balancer has a public address, or is reachable only
   * from inside the VPC.
   * @default "internet-facing"
   */
  scheme?: "internet-facing" | "internal";
  /**
   * The range of addresses allowed to reach the Workers' ports.
   * @default "0.0.0.0/0"
   */
  ingressCidr?: string;
}

/**
 * Run a workerd pool on EC2: instances that are the pool's nodes, each
 * running workerd in Docker and serving every Worker given the pool, behind
 * a Network Load Balancer with a listener for each Worker's port. The
 * nodes form a cluster through the pool's S3 bucket and reach each other on
 * port 7000, which their security group admits only from itself.
 *
 * The instances reach the bucket as their instance role, which the pool
 * grants it: no access key exists. The cluster's key and the Workers'
 * secrets are kept in a Secrets Manager secret of the pool's own, which
 * each instance reads with its role as it starts.
 *
 * The pool is given its bucket as a Layer: `WorkerdAWS.S3Bucket` declares
 * one. Choose `WorkerdAWS.EcsPool` to have Fargate run the nodes instead.
 *
 * ### Running Workers on EC2
 * **Example:** Three instances in a VPC of the pool's own
 * ```typescript
 * export const Bucket = WorkerdAWS.S3Bucket("State");
 *
 * export const Default = WorkerdAWS.Ec2Pool("Default", { replicas: 3 }).pipe(
 *   Layer.provide(Bucket),
 * );
 * ```
 *
 * **Example:** Larger instances in your own VPC
 * ```typescript
 * export const Default = WorkerdAWS.Ec2Pool("Default", {
 *   instanceType: "c7i.large",
 *   network: { vpcId: network.vpcId, subnetIds: network.publicSubnetIds },
 * }).pipe(Layer.provide(Bucket));
 * ```
 *
 * @layer
 * @provides Workerd.PoolHost
 * @product AWS
 */
export const Ec2Pool = (
  id: string,
  options: Ec2PoolOptions = {},
): Layer.Layer<PoolHost, never, Stack | Providers | ClusterBucket | AWS.Providers> =>
  makePoolLayer<Providers | AWS.Providers, Ingress>({
    label: "WorkerdAWS.Ec2Pool",
    id,
    settings: options,
    // A load balancer's name is at most 32 characters.
    nameLength: 32,
    ingress: () => declareIngress(id, options),
    // One target group and one listener for each Worker's port.
    url: (ingress, socket) => declareRoute(id, ingress, socket, "instance"),
    nodes: ({ ingress, bucket, program, environment, secrets, declared }) =>
      Effect.gen(function* () {
        // One secret for the node: the launcher spreads it into the
        // environment workerd reads.
        const secret = yield* SecretsManager.Secret(`${id}Secrets`, {
          // As base64: the instance reads it into an environment file.
          secretString: secretString(secrets, "base64"),
        });
        const subnets = ingress.network.subnetIds;
        const instances: EC2.Instance[] = [];
        for (let i = 0; i < (options.replicas ?? 2); i++) {
          const instance = yield* EC2.Instance(`${id}Node${i}`, {
            // The node image, run on the instance's own network: workerd
            // finds its private address there.
            context: program.pipe(Output.map((p) => p.dir)) as unknown as string,
            imageId: EC2.amazonLinux2023(),
            instanceType: options.instanceType ?? "t3.small",
            subnetId: subnets[i % subnets.length] as Input<EC2.SubnetId>,
            securityGroupIds: [ingress.nodes.groupId],
            associatePublicIpAddress: ingress.network.assignPublicIp ?? true,
            env: environment.pipe(
              Output.map((env) => ({
                ...env,
                // The launcher serves the instance role's keys to workerd,
                // which reads them only from a container credentials endpoint.
                ...(isS3(bucket) ? { WORKERD_AWS_INSTANCE_ROLE: "1" } : {}),
              })),
            ) as unknown as Record<string, string>,
            secrets: {
              // Pinned to the version deployed: a new value restarts workerd with it.
              WORKERD_SECRETS: Output.all(secret.secretArn, secret.versionId).pipe(
                Output.map(([arn, version]) =>
                  version === undefined ? arn : `${arn}:::${version}`,
                ),
              ) as unknown as string,
            },
          });
          // The instances reach the bucket as their role: no key is created.
          if (isS3(bucket)) {
            yield* instance.bind`ClusterBucket`({ policyStatements: bucketStatements(bucket) });
          }
          // Each Worker's target group forwards its port to every instance.
          for (const socket of declared) {
            yield* ELBv2.TargetGroupAttachment(`${id}${socket.name}Node${i}`, {
              targetGroupArn: socket.route.route!.targetGroupArn as never,
              targetId: instance.instanceId as unknown as string,
              port: socket.port,
            });
          }
          instances.push(instance);
        }
        return Output.all(...instances.map((instance) => instance.instanceId));
      }),
  });
