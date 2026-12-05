/**
 * What the AWS pools share: the VPC their nodes run in, the security group
 * that keeps the cluster's port between them, and the Network Load Balancer
 * that forwards each Worker's port.
 *
 * @internal
 */
import * as EC2 from "@alchemy.run/aws/EC2";
import * as ELBv2 from "@alchemy.run/aws/ELBv2";
import type * as AWS from "@alchemy.run/aws/Providers";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { CLUSTER_PORT } from "../../internal/Naming.ts";
import type { S3BucketShape } from "../S3Bucket.ts";

/** How long a load balancer drains a node's connections before it stops. */
export const DEREGISTRATION_DELAY_SECONDS = 30;

export interface PoolNetwork {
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

export interface IngressOptions {
  network?: PoolNetwork | Effect.Effect<PoolNetwork, never, AWS.Providers>;
  scheme?: "internet-facing" | "internal";
  ingressCidr?: string;
}

export interface Ingress {
  readonly network: PoolNetwork;
  readonly balancer: ELBv2.LoadBalancer;
  readonly nodes: EC2.SecurityGroup;
}

export const isS3 = (bucket: unknown): bucket is S3BucketShape =>
  typeof bucket === "object" && bucket !== null && "bucketArn" in bucket;

/**
 * A VPC of the pool's own, with public subnets in two zones. `EC2.Network`
 * reads the region and credentials the Stack's AWS providers deploy with.
 */
const ownNetwork = (id: string) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the region and credentials are ambient wherever AWS's providers are
  Effect.map(
    EC2.Network(`${id}Network`, { cidrBlock: "10.47.0.0/16", availabilityZones: 2 }),
    (own): PoolNetwork => ({
      vpcId: own.vpcId,
      subnetIds: own.publicSubnetIds,
      assignPublicIp: true,
    }),
  ) as Effect.Effect<PoolNetwork, never, AWS.Providers>;

/** The VPC, the nodes' security group and the load balancer of a pool. */
export const declareIngress = (id: string, options: IngressOptions) =>
  Effect.gen(function* () {
    const network: PoolNetwork =
      options.network === undefined
        ? yield* ownNetwork(id)
        : Effect.isEffect(options.network)
          ? yield* options.network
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
  });

/** One target group and one listener for a Worker's port. */
export const declareRoute = (
  id: string,
  { network, balancer }: Ingress,
  socket: { readonly name: string; readonly port: number },
  targetType: "ip" | "instance",
) =>
  Effect.gen(function* () {
    const targets = yield* ELBv2.TargetGroup(`${id}${socket.name}Targets`, {
      vpcId: network.vpcId as string,
      port: socket.port,
      protocol: "TCP",
      targetType,
      attributes: {
        // A node leaving the pool hands its objects to the others when it
        // stops; the default 300 seconds of draining before it is stopped
        // only delays that, and every deploy that replaces a node.
        "deregistration_delay.timeout_seconds": String(DEREGISTRATION_DELAY_SECONDS),
      },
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
  });

/** What a node's role needs to keep a cluster's state in an S3 bucket. */
export const bucketStatements = (bucket: S3BucketShape) => [
  {
    Effect: "Allow" as const,
    Action: ["s3:ListBucket"],
    Resource: [bucket.bucketArn as string],
  },
  {
    Effect: "Allow" as const,
    Action: [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:AbortMultipartUpload",
      "s3:ListMultipartUploadParts",
    ],
    Resource: [Output.interpolate`${bucket.bucketArn}/*` as unknown as string],
  },
];

/**
 * A node's secrets as the one JSON object the launcher spreads into its
 * environment: as base64 where the host passes it through a file that
 * would alter its quotes.
 */
export const secretString = (
  secrets: Output.Output<Record<string, Redacted.Redacted<string>>>,
  encoding: "json" | "base64" = "json",
) =>
  secrets.pipe(
    Output.map((all) => {
      const json = JSON.stringify(
        Object.fromEntries(Object.entries(all).map(([key, value]) => [key, Redacted.value(value)])),
      );
      return Redacted.make(
        encoding === "base64" ? Buffer.from(json, "utf8").toString("base64") : json,
      );
    }),
  );
