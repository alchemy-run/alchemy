import * as EC2 from "@alchemy.run/aws/EC2";
import * as ECS from "@alchemy.run/aws/ECS";
import * as ELBv2 from "@alchemy.run/aws/ELBv2";
import type * as AWS from "@alchemy.run/aws/Providers";
import * as SecretsManager from "@alchemy.run/aws/SecretsManager";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { ClusterBucket, PoolHost } from "../Host.ts";
import { CLUSTER_PORT } from "../internal/Naming.ts";
import { makePoolLayer, type PoolSettings } from "../internal/PoolHost.ts";
import type { Providers } from "../Providers.ts";
import type { S3BucketShape } from "./S3Bucket.ts";

/** The VPC a pool's tasks run in. */
export interface EcsPoolNetwork {
  readonly vpcId: Input<string>;
  /** The subnets the tasks run in. */
  readonly subnetIds: ReadonlyArray<Input<string>>;
  /**
   * The subnets the load balancer is in, when the tasks' are private.
   * @default the tasks' subnets
   */
  readonly publicSubnetIds?: ReadonlyArray<Input<string>>;
  /**
   * Give each task a public address, for subnets with no NAT gateway.
   * @default true
   */
  readonly assignPublicIp?: boolean;
}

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
  network?: EcsPoolNetwork | Effect.Effect<EcsPoolNetwork, never, any>;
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

const isS3 = (bucket: unknown): bucket is S3BucketShape =>
  typeof bucket === "object" && bucket !== null && "bucketArn" in bucket;

interface Ingress {
  readonly network: EcsPoolNetwork;
  readonly balancer: ELBv2.LoadBalancer;
  readonly nodes: EC2.SecurityGroup;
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
    ingress: () =>
      Effect.gen(function* () {
        const network: EcsPoolNetwork =
          options.network === undefined
            ? yield* Effect.map(
                EC2.Network(`${id}Network`, { cidrBlock: "10.47.0.0/16", availabilityZones: 2 }),
                (own) => ({
                  vpcId: own.vpcId,
                  subnetIds: own.publicSubnetIds,
                  assignPublicIp: true,
                }),
              )
            : Effect.isEffect(options.network)
              ? // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- a network declared in the Stack, which provides what it needs
                yield* options.network
              : options.network;
        const vpcId = network.vpcId as Input<EC2.VpcId>;
        const nodes = yield* EC2.SecurityGroup(`${id}NodesGroup`, {
          vpcId,
          description: "workerd pool nodes",
          egress: [{ ipProtocol: "-1", cidrIpv4: "0.0.0.0/0" }],
        });
        // The nodes reach each other on the cluster port, and nothing else does.
        yield* EC2.SecurityGroupRule(`${id}NodePeers`, {
          groupId: nodes.groupId,
          type: "ingress",
          ipProtocol: "tcp",
          fromPort: CLUSTER_PORT,
          toPort: CLUSTER_PORT,
          referencedGroupId: nodes.groupId,
        });
        // A Network Load Balancer passes each Worker's port straight
        // through, so its clients' addresses reach the nodes' group.
        yield* EC2.SecurityGroupRule(`${id}NodeWorkers`, {
          groupId: nodes.groupId,
          type: "ingress",
          ipProtocol: "tcp",
          fromPort: 1024,
          toPort: 65535,
          cidrIpv4: options.ingressCidr ?? "0.0.0.0/0",
        });
        const balancer = yield* ELBv2.LoadBalancer(`${id}Balancer`, {
          type: "network",
          scheme: options.scheme ?? "internet-facing",
          subnets: [...(network.publicSubnetIds ?? network.subnetIds)] as Input<EC2.SubnetId>[],
        });
        return { network, balancer, nodes };
      }),
    // One target group and one listener for each Worker's port.
    url: ({ network, balancer }, socket) =>
      Effect.gen(function* () {
        const targets = yield* ELBv2.TargetGroup(`${id}${socket.name}Targets`, {
          vpcId: network.vpcId as string,
          port: socket.port,
          protocol: "TCP",
          targetType: "ip",
        });
        const listener = yield* ELBv2.Listener(`${id}${socket.name}Listener`, {
          loadBalancerArn: balancer.loadBalancerArn,
          port: socket.port,
          protocol: "TCP",
          targetGroupArn: targets.targetGroupArn,
        });
        return {
          url: Output.all(balancer.dnsName, listener.listenerArn).pipe(
            Output.map(([dns]) => `http://${dns}:${socket.port}`),
          ),
          // Ordered after the listener: ECS refuses a target group that
          // no load balancer uses.
          route: {
            targetGroupArn: Output.all(targets.targetGroupArn, listener.listenerArn).pipe(
              Output.map(([arn]) => arn),
            ),
          },
        };
      }),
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
          secretString: secrets.pipe(
            Output.map((all) =>
              Redacted.make(
                JSON.stringify(
                  Object.fromEntries(
                    Object.entries(all).map(([key, value]) => [key, Redacted.value(value)]),
                  ),
                ),
              ),
            ),
          ),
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
          yield* service.bind`ClusterBucket`({
            policyStatements: [
              {
                Effect: "Allow",
                Action: ["s3:ListBucket"],
                Resource: [bucket.bucketArn as string],
              },
              {
                Effect: "Allow",
                Action: [
                  "s3:GetObject",
                  "s3:PutObject",
                  "s3:DeleteObject",
                  "s3:AbortMultipartUpload",
                  "s3:ListMultipartUploadParts",
                ],
                Resource: [Output.interpolate`${bucket.bucketArn}/*` as unknown as string],
              },
            ],
          });
        }
        return service.serviceArn;
      }),
  });
