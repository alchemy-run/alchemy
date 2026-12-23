import * as EC2 from "@alchemy.run/aws/EC2";
import * as ECS from "@alchemy.run/aws/ECS";
import type { ClusterArn } from "@alchemy.run/aws/ECS/Cluster";
import * as IAM from "@alchemy.run/aws/IAM";
import * as Logs from "@alchemy.run/aws/Logs";
import type { Providers } from "@alchemy.run/aws/Providers";
import { CurrentRegion } from "@alchemy.run/aws/Region";
import type { DnsAdapter } from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  type BackendSize,
  CADDY_MEMORY,
  caddyfile,
  CLOUD_PORT,
  SITE_PORT,
} from "../internal/selfhosted.ts";
import { InstanceSpec } from "./InstanceSpec.ts";
import { PRIVATE_ADDRESS } from "./Platform.ts";
import { PublicEndpoint } from "./PublicEndpoint.ts";

/** Follows Caddy 2, whose certificate handling has to keep up with the CAs. */
const CADDY_IMAGE = "public.ecr.aws/docker/library/caddy:2";
/** On the instance's disk, so certificates outlive a task. */
const CADDY_DATA = "/var/lib/convex/caddy";
/** On the instance's disk, so a SQLite backend's data outlives a task. */
const SQLITE_DATA = "/var/lib/convex/data";

export interface Ec2Compute {
  /** Runs the backend on one EC2 instance. */
  type: "ec2";
  /**
   * The instance type. It needs at least 2 GiB of memory. Changing it replaces
   * the instance.
   * @default "t4g.medium"
   */
  instanceType?: string;
  /**
   * The AMI, which must be an ECS-optimized Amazon Linux 2023 one. Setting
   * another replaces the instance, which is how the system gets updated.
   * @default the one AWS recommends at the first deploy, kept from then on
   */
  imageId?: string;
  /**
   * A contact address for the certificates. With one, Caddy turns to ZeroSSL
   * when Let's Encrypt refuses a certificate, such as after five for the same
   * host in a week. Both CAs receive the address.
   */
  email?: string;
}

export interface Ec2ServiceProps {
  compute: Ec2Compute;
  image: string;
  mirror: boolean;
  /** What the user asked for. The rest follows the instance type. */
  size: Partial<BackendSize>;
  hosts: { cloud: string; site: string };
  dns: DnsAdapter<Providers>;
  clusterArn: Input<ClusterArn>;
  subnetId: Input<EC2.SubnetId>;
  securityGroupId: Input<EC2.SecurityGroupId>;
  onSqlite: boolean;
  container: {
    entryPoint?: string[];
    command?: string[];
    linuxParameters: { initProcessEnabled: boolean };
  };
  healthCheck: ECS.ServiceContainerHealthCheck;
  env: (size: BackendSize) => Record<string, string>;
  /** Variables whose values are only known once their resources exist. */
  resourceEnv: Record<string, Input<string>>;
  secrets: Input<Record<string, string>>;
  storagePolicyArn: Input<string>;
  logRetention?: Duration.Input;
  tags?: Record<string, string>;
}

/**
 * The backend on one EC2 instance with a fixed address, and Caddy beside it for
 * TLS. ECS places both containers there, as it does on Fargate.
 */
export const Ec2Service = Effect.fn(function* (props: Ec2ServiceProps) {
  const { tags } = props;
  const instanceType = props.compute.instanceType ?? "t4g.medium";
  const spec = yield* InstanceSpec("InstanceSpec", {
    instanceType,
    imageId: props.compute.imageId,
    subnetId: props.subnetId,
    ...props.size,
  });

  const role = yield* IAM.Role("InstanceRole", {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "ec2.amazonaws.com" },
          Action: ["sts:AssumeRole"],
        },
      ],
    },
    managedPolicyArns: ["arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role"],
    // Session Manager is the way in: there's no SSH key and no open port. AWS's
    // own policy for it can also read every SSM parameter, secrets included.
    inlinePolicies: {
      SessionManager: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Action: [
              "ssm:UpdateInstanceInformation",
              "ssmmessages:CreateControlChannel",
              "ssmmessages:CreateDataChannel",
              "ssmmessages:OpenControlChannel",
              "ssmmessages:OpenDataChannel",
              "ec2messages:AcknowledgeMessage",
              "ec2messages:DeleteMessage",
              "ec2messages:FailMessage",
              "ec2messages:GetEndpoint",
              "ec2messages:GetMessages",
              "ec2messages:SendReply",
            ],
            Resource: ["*"],
          },
        ],
      },
    },
    tags,
  });
  const profile = yield* IAM.InstanceProfile("InstanceProfile", { roleName: role.roleName });

  const address = yield* EC2.EIP("Address", { tags });
  const instance = yield* EC2.Instance("Instance", {
    imageId: spec.imageId,
    instanceType,
    subnetId: props.subnetId,
    securityGroupIds: [props.securityGroupId],
    instanceProfileName: profile.instanceProfileName,
    // It holds the certificates' keys, and a SQLite backend's data.
    rootVolumeEncrypted: true,
    // Its first address, until the Elastic IP takes over.
    associatePublicIpAddress: true,
    // A fixed address makes a replacement delete the old instance first, so two
    // backends never run against one database.
    privateIpAddress: PRIVATE_ADDRESS,
    // One hop keeps the containers, which run the app's code, away from the
    // instance's own credentials.
    metadataOptions: { httpTokens: "required", httpPutResponseHopLimit: 1 },
    // Any change here replaces the instance. The type is in it because ECS
    // refuses an instance that comes back as another type.
    userData: Output.map(Output.asOutput(props.clusterArn as ClusterArn), (arn: string) =>
      Redacted.make(`#!/bin/bash
# ${instanceType}
set -euo pipefail
mkdir -p ${CADDY_DATA} ${SQLITE_DATA}
echo "ECS_CLUSTER=${arn.split("/").at(-1)}" >> /etc/ecs/ecs.config
`),
    ),
    tags,
  });
  const association = yield* EC2.EIPAssociation("AddressAssociation", {
    allocationId: address.allocationId,
    instanceId: instance.instanceId,
  });

  for (const [recordId, name] of [
    ["CloudAddress", props.hosts.cloud],
    ["SiteAddress", props.hosts.site],
  ] as const) {
    yield* props.dns.alias(recordId, {
      name,
      target: { ipv4: Output.map(address.publicIp, (ip) => [ip]) },
    });
  }

  const caddyLogs = yield* Logs.LogGroup("CaddyLogs", { retention: props.logRetention, tags });
  const region = yield* CurrentRegion;

  // The variables' names don't depend on the size, only their values do.
  const sizedEnv = Object.fromEntries(
    Object.keys(props.env({ cpu: 1024, memory: 1024 })).map((name) => [
      name,
      Output.map(
        Output.all(spec.cpu, spec.memory),
        ([cpu, memory]) => props.env({ cpu, memory })[name]!,
      ),
    ]),
  );

  const service = yield* ECS.Service("Service", {
    cluster: { clusterArn: props.clusterArn as ClusterArn },
    image: props.image,
    mirror: props.mirror,
    launchType: "EC2",
    requiresCompatibilities: ["EC2"],
    // Not host networking, which would skip the metadata hop limit above.
    networkMode: "bridge",
    runtimePlatform: {
      cpuArchitecture: Output.map(spec.architecture, (name) =>
        name === "arm64" ? ("ARM64" as const) : ("X86_64" as const),
      ),
      operatingSystemFamily: "LINUX",
    },
    cpu: spec.cpu,
    memory: Output.map(spec.memory, (memory) => memory + CADDY_MEMORY),
    desiredCount: 1,
    // One task, always: the backend holds an exclusive lease on its database.
    deploymentConfiguration: { minimumHealthyPercent: 0, maximumPercent: 100 },
    healthCheck: props.healthCheck,
    volumes: [
      { name: "caddy", host: { sourcePath: CADDY_DATA } },
      ...(props.onSqlite ? [{ name: "data", host: { sourcePath: SQLITE_DATA } }] : []),
    ],
    container: {
      name: "backend",
      ...props.container,
      memory: spec.memory,
      // For Caddy, over the host. The security group keeps them private. A
      // Docker link would copy the backend's secrets into Caddy's environment.
      portMappings: [CLOUD_PORT, SITE_PORT].map((port) => ({
        containerPort: port,
        hostPort: port,
        protocol: "tcp" as const,
      })),
      ...(props.onSqlite
        ? { mountPoints: [{ sourceVolume: "data", containerPath: "/convex/data" }] }
        : {}),
      // The service follows the instance and its address, so a replaced one gets
      // a new task before anything uses the backend.
      dockerLabels: {
        "alchemy.convex.instance": association.instanceId,
      },
    },
    sidecars: [
      {
        name: "caddy",
        image: CADDY_IMAGE,
        essential: true,
        memory: CADDY_MEMORY,
        portMappings: [
          { containerPort: 80, hostPort: 80, protocol: "tcp" },
          { containerPort: 443, hostPort: 443, protocol: "tcp" },
        ],
        entryPoint: ["sh", "-c"],
        command: [
          'printf "%s" "$CADDYFILE" > /tmp/Caddyfile && exec caddy run --adapter caddyfile --config /tmp/Caddyfile',
        ],
        environment: [{ name: "CADDYFILE", value: caddyfile(props.hosts, props.compute.email) }],
        mountPoints: [{ sourceVolume: "caddy", containerPath: "/data" }],
        logConfiguration: {
          logDriver: "awslogs",
          options: {
            "awslogs-group": caddyLogs.logGroupName,
            "awslogs-region": region,
            "awslogs-stream-prefix": "caddy",
          },
        },
      },
    ],
    env: { ...sizedEnv, ...props.resourceEnv },
    secrets: props.secrets,
    taskRoleManagedPolicyArns: [props.storagePolicyArn],
    logging: { retention: props.logRetention },
    tags,
  });

  const endpoint = yield* PublicEndpoint("Endpoint", {
    url: `https://${props.hosts.cloud}`,
    siteUrl: `https://${props.hosts.site}`,
    publicIp: association.publicIp,
    logGroupName: caddyLogs.logGroupName,
    revision: service.taskDefinitionArn,
  });

  return { service, endpoint, instance };
});
