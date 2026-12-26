/**
 * `AIAWS.EcsSandboxes` under a Lambda host, for the workspaces conformance
 * cases: each sandbox is a task of an image, working in a directory of its
 * own on EFS.
 */
import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as AWS from "@alchemy.run/aws";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { workspaceRoutes } from "../../workspaces/app.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

const Network = AWS.EC2.Network("EcsSandboxesNetwork", {
  cidrBlock: "10.68.0.0/16",
  availabilityZones: 1,
  nat: "single",
});

const Capacity = Effect.gen(function* () {
  const cluster = yield* AWS.ECS.Cluster("EcsSandboxesCluster", {});
  const network = yield* Network;
  return yield* AWS.ECS.CapacityProvider("EcsSandboxesCapacity", {
    cluster: cluster.clusterName,
    managedInstancesProvider: {
      instanceLaunchTemplate: {
        networkConfiguration: { subnets: network.privateSubnetIds },
        nitroEnclavesEnabled: true,
      },
    },
  });
});

const Base = AWS.ECS.Task("EcsSandboxesBase", {
  image: "python:3.12-slim",
  cpu: 1024,
  memory: 2048,
  isolation: "isolated",
});

/**
 * Where each sandbox's files live. Tasks reach the file system through a
 * mount target in their subnet, which admits NFS from inside the VPC.
 */
const Root = Effect.gen(function* () {
  const network = yield* Network;
  const fileSystem = yield* AWS.EFS.FileSystem("EcsSandboxesFiles", {});
  const nfs = yield* AWS.EC2.SecurityGroup("EcsSandboxesNfs", {
    vpcId: network.vpcId,
    description: "NFS to the EcsSandboxes test file system, from its VPC",
    ingress: [{ ipProtocol: "tcp", fromPort: 2049, toPort: 2049, cidrIpv4: "10.68.0.0/16" }],
  });
  yield* AWS.EFS.MountTarget("EcsSandboxesTarget", {
    fileSystemId: fileSystem.fileSystemId,
    subnetId: network.privateSubnetIds[0]!,
    securityGroups: [nfs.groupId],
  });
  return yield* AWS.EFS.AccessPoint("EcsSandboxesRoot", {
    fileSystemId: fileSystem.fileSystemId,
    // The image's commands run as root, which this user stands in for.
    posixUser: { uid: 1000, gid: 1000 },
    rootDirectory: {
      path: "/workspaces",
      creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "755" },
    },
  });
});

const SandboxesLive = AIAWS.EcsSandboxes(Capacity, Base, { idleTimeout: "5 minutes" }).pipe(
  Layer.provide(AIAWS.EfsWorkspaces(Root)),
);

export class EcsSandboxesFunction extends AWS.Lambda.Function<AWS.Lambda.Function>()(
  "EcsSandboxesFunction",
) {}

export default EcsSandboxesFunction.make(
  // The first sandbox waits for ECS to launch an instance.
  { main, functionUrl: true, timeout: Duration.seconds(285), memorySize: 512 },
  Effect.gen(function* () {
    const sandboxes = yield* AI.Sandboxes;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        return (
          (yield* workspaceRoutes(sandboxes, url) ?? Effect.succeed(undefined)) ??
          HttpServerResponse.text("not found", { status: 404 })
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(SandboxesLive)),
);
