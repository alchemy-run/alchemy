import * as AWS from "@alchemy.run/aws";
import { SecurityGroup } from "@alchemy.run/aws/EC2/SecurityGroup";
import { Subnet } from "@alchemy.run/aws/EC2/Subnet";
import { Cluster } from "@alchemy.run/aws/ECS/Cluster";
import { Service, ServiceDidNotStabilize } from "@alchemy.run/aws/ECS/Service";
import { Listener } from "@alchemy.run/aws/ELBv2/Listener";
import { LoadBalancer } from "@alchemy.run/aws/ELBv2/LoadBalancer";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as ecs from "@distilled.cloud/aws/ecs";
import * as elbv2 from "@distilled.cloud/aws/elastic-load-balancing-v2";
import * as iam from "@distilled.cloud/aws/iam";
import * as Provider from "alchemy/Provider";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { getDefaultVpc, getDefaultVpcNetwork } from "../DefaultVpc.ts";
import { driftActions, repairDrift, waitForDrift } from "../drift.ts";
import { assertSubnetGone, assertVpcGone } from "../EC2/Gone.ts";
import { reclaimTaskDefinitionFamily } from "./reclaimTaskDefinitionFamily.ts";

const { test } = Test.make({ providers: AWS.providers() });

// Canonical `list()` test (AWS account/region collection, fanned out per
// cluster): deploy a real cluster + service, resolve the provider from context
// via the typed `findProvider`, call `list()`, and assert the deployed service
// appears in the exhaustively-paginated result
// (listClusters -> listServices -> describeServices hydration).
//
// To stay inside the speed budget we avoid building/pushing a Docker image
// (the canonical `AWS.ECS.Task` resource) and instead register a minimal task
// definition against a public image and run the service at `desiredCount: 0`,
// so `createService` returns immediately without waiting for Fargate task
// placement. Networking is a stack-owned subnet in the standing default VPC
// (no NAT/IGW needed since no task is ever launched).
test.provider(
  "list enumerates the deployed service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Reclaim any revisions a previously-killed run left behind, and
      // guarantee full deletion (deregister + delete) on success, failure,
      // and interruption.
      const family = "alchemy-test-ecs-service-list";
      yield* reclaimTaskDefinitionFamily(family);
      yield* Effect.addFinalizer(() => reclaimTaskDefinitionFamily(family).pipe(Effect.ignore));

      // Register a minimal Fargate task definition pointing at a public image.
      const registered = yield* ecs.registerTaskDefinition({
        family,
        networkMode: "awsvpc",
        requiresCompatibilities: ["FARGATE"],
        cpu: "256",
        memory: "512",
        containerDefinitions: [
          {
            name: "app",
            image: "public.ecr.aws/nginx/nginx:stable",
            essential: true,
            portMappings: [{ containerPort: 80, protocol: "tcp" }],
          },
        ],
      });
      const taskDefinitionArn = registered.taskDefinition?.taskDefinitionArn;
      if (!taskDefinitionArn) {
        return yield* Effect.die(
          new Error("registerTaskDefinition returned no task definition ARN"),
        );
      }
      const defaultVpc = yield* getDefaultVpc;

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const subnet = yield* Subnet("ListServiceSubnet", {
            vpcId: defaultVpc.vpcId,
            cidrBlock: defaultVpc.subnetCidrBlock(234),
          });
          const cluster = yield* Cluster("ListServiceCluster", {
            clusterName: "alchemy-test-ecs-service-list",
          });
          return yield* Service("ListService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 80 },
            desiredCount: 0,
            vpcId: defaultVpc.vpcId,
            subnets: [subnet.subnetId],
          });
        }),
      );

      const provider = yield* Provider.findProvider(Service);
      const all = yield* provider.list();

      expect(all.some((s) => s.serviceArn === service.serviceArn)).toBe(true);
      const found = all.find((s) => s.serviceArn === service.serviceArn);
      expect(found?.serviceName).toEqual(service.serviceName);
      expect(found?.clusterArn).toEqual(service.clusterArn);

      yield* stack.destroy();

      yield* reclaimTaskDefinitionFamily(family);

      // Out-of-band gone-proof: the cluster (deleted after its service) is
      // INACTIVE or absent, so nothing this test created is left ACTIVE.
      const after = yield* ecs.describeClusters({ clusters: ["alchemy-test-ecs-service-list"] });
      expect((after.clusters ?? []).some((c) => c.status === "ACTIVE")).toBe(false);
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"] },
);

// In-place reconcile coverage: create a service at desiredCount 0 (so
// createService returns immediately without waiting on Fargate placement),
// then update the network configuration (assignPublicIp), desiredCount, the
// deployment circuit breaker, and tags — and assert the service was updated in
// place (SAME serviceArn, no replacement). This exercises the per-aspect
// updateService + tag-sync path and the narrowed `diff` (these fields must NOT
// force a replace).
test.provider(
  "service applies network / desiredCount / deployment / tag changes in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const family = "alchemy-test-ecs-service-inplace";
      yield* reclaimTaskDefinitionFamily(family);
      yield* Effect.addFinalizer(() => reclaimTaskDefinitionFamily(family).pipe(Effect.ignore));

      const registered = yield* ecs.registerTaskDefinition({
        family,
        networkMode: "awsvpc",
        requiresCompatibilities: ["FARGATE"],
        cpu: "256",
        memory: "512",
        containerDefinitions: [
          {
            name: "app",
            image: "public.ecr.aws/nginx/nginx:stable",
            essential: true,
            portMappings: [{ containerPort: 80, protocol: "tcp" }],
          },
        ],
      });
      const taskDefinitionArn = registered.taskDefinition?.taskDefinitionArn!;
      const defaultVpc = yield* getDefaultVpc;

      const deployService = (props: {
        desiredCount: number;
        assignPublicIp: boolean;
        tags: Record<string, string>;
        circuitBreaker: boolean;
      }) =>
        stack.deploy(
          Effect.gen(function* () {
            const subnet = yield* Subnet("InPlaceSubnet", {
              vpcId: defaultVpc.vpcId,
              cidrBlock: defaultVpc.subnetCidrBlock(235),
            });
            const cluster = yield* Cluster("InPlaceCluster", {
              clusterName: "alchemy-test-ecs-service-inplace",
            });
            return yield* Service("InPlaceService", {
              cluster,
              task: { taskDefinitionArn, containerName: "app", port: 80 },
              desiredCount: props.desiredCount,
              vpcId: defaultVpc.vpcId,
              subnets: [subnet.subnetId],
              assignPublicIp: props.assignPublicIp,
              tags: props.tags,
              deploymentConfiguration: {
                minimumHealthyPercent: 100,
                maximumPercent: 200,
                deploymentCircuitBreaker: {
                  enable: props.circuitBreaker,
                  rollback: props.circuitBreaker,
                },
              },
            });
          }),
        );

      const created = yield* deployService({
        desiredCount: 0,
        assignPublicIp: false,
        tags: { env: "test", keep: "v1" },
        circuitBreaker: false,
      });

      const updated = yield* deployService({
        desiredCount: 0,
        assignPublicIp: true,
        tags: { env: "test", added: "new" },
        circuitBreaker: true,
      });

      // No replacement — identity is stable.
      expect(updated.serviceArn).toEqual(created.serviceArn);

      // Verify out-of-band that updateService applied the changes.
      const described = yield* ecs.describeServices({
        cluster: updated.clusterArn,
        services: [updated.serviceName],
        include: ["TAGS"],
      });
      const svc = described.services?.[0];
      expect(svc?.serviceArn).toEqual(created.serviceArn);
      expect(svc?.taskDefinition).toEqual(taskDefinitionArn);
      expect(svc?.runningCount).toBe(0);
      expect(svc?.pendingCount).toBe(0);
      expect(svc?.deployments).toHaveLength(1);
      expect(svc?.deployments?.[0]?.status).toBe("PRIMARY");
      expect(svc?.deployments?.[0]?.rolloutState).toBe("COMPLETED");
      expect(svc?.deploymentConfiguration?.deploymentCircuitBreaker?.enable).toBe(true);
      expect(svc?.networkConfiguration?.awsvpcConfiguration?.assignPublicIp).toBe("ENABLED");

      // Tag reconcile: `keep` removed, `added` present, `env` retained.
      const tagMap = Object.fromEntries((svc?.tags ?? []).map((t) => [t.key, t.value]));
      expect(tagMap.added).toBe("new");
      expect(tagMap.env).toBe("test");
      expect(tagMap.keep).toBeUndefined();

      // #2688: `read` must observe the service's deployment settings and the
      // cluster's tags, or out-of-band changes read as `unchanged`.
      const allUnchanged = (actions: Record<string, string | undefined>) =>
        Object.values(actions).every((action) => action === "unchanged");
      expect(allUnchanged(yield* driftActions(stack))).toBe(true);
      yield* ecs.updateService({
        cluster: updated.clusterArn,
        service: updated.serviceName,
        deploymentConfiguration: {
          minimumHealthyPercent: 100,
          maximumPercent: 200,
          deploymentCircuitBreaker: { enable: false, rollback: false },
        },
      });
      yield* ecs.tagResource({
        resourceArn: updated.clusterArn,
        tags: [{ key: "team", value: "out-of-band" }],
      });
      expect(
        (yield* waitForDrift(stack, "InPlaceService", "drifted"))?.attr?.configuration
          ?.deploymentConfiguration?.deploymentCircuitBreaker?.enable,
      ).toBe(false);
      expect((yield* waitForDrift(stack, "InPlaceCluster", "drifted"))?.attr?.tags?.team).toBe(
        "out-of-band",
      );
      yield* repairDrift(stack);
      expect(allUnchanged(yield* driftActions(stack))).toBe(true);
      const repairedService = yield* ecs.describeServices({
        cluster: updated.clusterArn,
        services: [updated.serviceName],
      });
      expect(
        repairedService.services?.[0]?.deploymentConfiguration?.deploymentCircuitBreaker?.enable,
      ).toBe(true);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      // Out-of-band gone-proof: the cluster (deleted after its service) is
      // INACTIVE or absent.
      const after = yield* ecs.describeClusters({ clusters: ["alchemy-test-ecs-service-inplace"] });
      expect((after.clusters ?? []).some((c) => c.status === "ACTIVE")).toBe(false);
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"], timeout: 420_000 },
);

test.provider(
  "a stale failed deployment does not fail the replacement deployment",
  (stack) =>
    Effect.gen(function* () {
      const family = "alchemy-test-ecs-service-failed-rollout";
      const stableImage = "public.ecr.aws/nginx/nginx:stable";
      const failingImage = "public.ecr.aws/docker/library/alpine:3.20";

      const registerTaskDefinition = (image: string, command?: string[]) =>
        ecs.registerTaskDefinition({
          family,
          networkMode: "awsvpc",
          requiresCompatibilities: ["FARGATE"],
          cpu: "256",
          memory: "512",
          containerDefinitions: [
            {
              name: "app",
              image,
              command,
              essential: true,
              portMappings: [{ containerPort: 80, protocol: "tcp" }],
            },
          ],
        });

      const deployService = (taskDefinitionArn: string, generation: string, desiredCount: number) =>
        stack.deploy(
          Effect.gen(function* () {
            const defaultVpc = yield* getDefaultVpc;
            const subnet = yield* Subnet("FailedRolloutSubnet", {
              vpcId: defaultVpc.vpcId,
              cidrBlock: defaultVpc.subnetCidrBlock(246),
            });
            const cluster = yield* Cluster("FailedRolloutCluster", { clusterName: family });
            return yield* Service("FailedRolloutService", {
              cluster,
              task: { taskDefinitionArn, containerName: "app", port: 80 },
              desiredCount,
              vpcId: defaultVpc.vpcId,
              subnets: [subnet.subnetId],
              assignPublicIp: true,
              tags: { generation },
              deploymentStabilizationTimeout: "8 minutes",
              deploymentConfiguration: {
                minimumHealthyPercent: 0,
                maximumPercent: 200,
                deploymentCircuitBreaker: { enable: true, rollback: false },
              },
            });
          }),
        );

      // Register cleanup before creating out-of-band task definitions.
      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* stack.destroy().pipe(Effect.ignore);
          yield* reclaimTaskDefinitionFamily(family).pipe(Effect.ignore);
        }),
      );

      const initialTask = yield* registerTaskDefinition(stableImage);
      const failingTask = yield* registerTaskDefinition(failingImage, ["sh", "-c", "exit 1"]);
      const recoveryTask = yield* registerTaskDefinition(stableImage);
      const initialTaskArn = initialTask.taskDefinition?.taskDefinitionArn!;
      const failingTaskArn = failingTask.taskDefinition?.taskDefinitionArn!;
      const recoveryTaskArn = recoveryTask.taskDefinition?.taskDefinitionArn!;

      const created = yield* deployService(initialTaskArn, "initial", 0);
      const describeService = ecs.describeServices({
        cluster: created.clusterArn,
        services: [created.serviceName],
      });
      const initialSnapshot = yield* describeService;

      const failed = yield* deployService(failingTaskArn, "failed", 1).pipe(Effect.result);
      expect(Result.isFailure(failed)).toBe(true);
      if (Result.isFailure(failed)) {
        expect(failed.failure).toBeInstanceOf(ServiceDidNotStabilize);
        if (failed.failure instanceof ServiceDidNotStabilize) {
          expect(failed.failure.message).toContain("reported a failed deployment");
          expect(failed.failure.expectedTaskDefinitionArn).toBe(failingTaskArn);
        }
      }
      const failedSnapshot = yield* describeService;
      const failedDeployment = failedSnapshot.services?.[0]?.deployments?.find(
        (deployment) => deployment.status === "PRIMARY",
      );
      expect(failedDeployment?.id).toBeDefined();
      expect(failedDeployment?.taskDefinition).toBe(failingTaskArn);
      expect(failedDeployment?.rolloutState).toBe("FAILED");
      const failedDeploymentId = failedDeployment!.id!;

      const [recovered, overlapping] = yield* Effect.all(
        [
          deployService(recoveryTaskArn, "recovered", 1),
          describeService.pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              times: 120,
              until: (response) => {
                const deployments = response.services?.[0]?.deployments ?? [];
                const primary = deployments.find((d) => d.status === "PRIMARY");
                return (
                  primary?.taskDefinition === recoveryTaskArn &&
                  primary.id !== failedDeploymentId &&
                  (primary.rolloutState === "COMPLETED" ||
                    deployments.some(
                      (d) => d.id === failedDeploymentId && d.rolloutState === "FAILED",
                    ))
                );
              },
            }),
          ),
        ],
        { concurrency: 2 },
      );
      expect(recovered.serviceArn).toBe(created.serviceArn);
      expect(recovered.taskDefinitionArn).toBe(recoveryTaskArn);
      const overlappingDeployments = overlapping.services?.[0]?.deployments ?? [];
      expect(
        overlappingDeployments.some(
          (d) => d.id === failedDeploymentId && d.rolloutState === "FAILED",
        ),
      ).toBe(true);
      const recoveryDeploymentId = overlappingDeployments.find((d) => d.status === "PRIMARY")?.id;
      expect(recoveryDeploymentId).toBeDefined();
      expect(recoveryDeploymentId).not.toBe(failedDeploymentId);

      const recoveredSnapshot = yield* describeService;
      const recoveredService = recoveredSnapshot.services?.[0];
      expect(recoveredService?.createdAt).toEqual(initialSnapshot.services?.[0]?.createdAt);
      expect(recoveredService?.deployments).toHaveLength(1);
      expect(recoveredService?.deployments?.[0]?.id).toBe(recoveryDeploymentId);
      expect(recoveredService?.deployments?.[0]?.rolloutState).toBe("COMPLETED");
      expect(recoveredService?.runningCount).toBe(1);
      expect(recoveredService?.pendingCount).toBe(0);

      yield* deployService(recoveryTaskArn, "forced-same-revision", 1);
      const forcedSnapshot = yield* describeService;
      const forcedService = forcedSnapshot.services?.[0];
      expect(forcedService?.deployments).toHaveLength(1);
      expect(forcedService?.deployments?.[0]?.id).not.toBe(recoveryDeploymentId);
      expect(forcedService?.deployments?.[0]?.taskDefinition).toBe(recoveryTaskArn);
      expect(forcedService?.deployments?.[0]?.rolloutState).toBe("COMPLETED");
      expect(forcedService?.runningCount).toBe(1);
      expect(forcedService?.pendingCount).toBe(0);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      const after = yield* ecs.describeClusters({ clusters: [family] });
      expect((after.clusters ?? []).some((c) => c.status === "ACTIVE")).toBe(false);
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"], timeout: 900_000 },
);

// Manual (user-supplied) load balancer: create an ALB + target group OUT OF
// BAND, pass it explicitly via `loadBalancers` with `public: false`, and assert
// (a) no Alchemy-managed ALB was created (no `url`/`loadBalancerArn` on the
// attributes) and (b) the service is wired to the supplied target group.
//
// ECS `createService` rejects a target group that is not associated with a load
// balancer (`InvalidParameterException`), so we provision a real (but minimal)
// ALB + listener + target group out of band across two AZ subnets, wire the
// service to that target group with `public: false`, and assert no
// Alchemy-managed ALB was created.
test.provider(
  "service wires a user-supplied target group without creating an ALB",
  (stack) =>
    Effect.gen(function* () {
      // Clean up any out-of-band ELBv2 leftovers from a prior interrupted run
      // BEFORE destroying the stack: a stale ALB holds ENIs in the
      // stack-owned subnets and prevents their deletion. It also keeps the
      // fresh ALB, target group, and listener consistently wired (a stale,
      // unassociated target group would make `createService` reject with
      // `InvalidParameterException`).
      const existingLbs = yield* elbv2
        .describeLoadBalancers({ Names: ["alchemy-test-ecs-manuallb"] })
        .pipe(Effect.catch(() => Effect.succeed({ LoadBalancers: [] })));
      for (const lb of existingLbs.LoadBalancers ?? []) {
        const ls = yield* elbv2
          .describeListeners({ LoadBalancerArn: lb.LoadBalancerArn! })
          .pipe(Effect.catch(() => Effect.succeed({ Listeners: [] })));
        for (const l of ls.Listeners ?? []) {
          yield* elbv2
            .deleteListener({ ListenerArn: l.ListenerArn! })
            .pipe(Effect.catch(() => Effect.void));
        }
        yield* elbv2
          .deleteLoadBalancer({ LoadBalancerArn: lb.LoadBalancerArn! })
          .pipe(Effect.catch(() => Effect.void));
      }
      if ((existingLbs.LoadBalancers ?? []).length > 0) {
        yield* Effect.sleep("8 seconds");
      }
      const existingTgs = yield* elbv2
        .describeTargetGroups({ Names: ["alchemy-test-ecs-manuallb"] })
        .pipe(Effect.catch(() => Effect.succeed({ TargetGroups: [] })));
      for (const tg of existingTgs.TargetGroups ?? []) {
        yield* elbv2.deleteTargetGroup({ TargetGroupArn: tg.TargetGroupArn! }).pipe(
          Effect.retry({
            while: (e) => e._tag === "ResourceInUseException",
            schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(5)]),
          }),
          Effect.catch(() => Effect.void),
        );
      }

      yield* stack.destroy();

      const family = "alchemy-test-ecs-service-manuallb";
      yield* reclaimTaskDefinitionFamily(family);
      yield* Effect.addFinalizer(() => reclaimTaskDefinitionFamily(family).pipe(Effect.ignore));

      const registered = yield* ecs.registerTaskDefinition({
        family,
        networkMode: "awsvpc",
        requiresCompatibilities: ["FARGATE"],
        cpu: "256",
        memory: "512",
        containerDefinitions: [
          {
            name: "app",
            image: "public.ecr.aws/nginx/nginx:stable",
            essential: true,
            portMappings: [{ containerPort: 80, protocol: "tcp" }],
          },
        ],
      });
      const taskDefinitionArn = registered.taskDefinition?.taskDefinitionArn!;
      const defaultVpc = yield* getDefaultVpc;

      // Resolve two available AZs in the active region — hardcoding zone
      // names breaks as soon as the profile targets a different region.
      const azResult = yield* ec2.describeAvailabilityZones({});
      const availableAzs = (azResult.AvailabilityZones ?? []).filter(
        (az) => az.State === "available",
      );
      const az1 = availableAzs[0]?.ZoneName!;
      const az2 = availableAzs[1]?.ZoneName!;

      // Deploy networking first so we can resolve concrete ids for the
      // out-of-band ELBv2 resources.
      const net = yield* stack.deploy(
        Effect.gen(function* () {
          const subnetA = yield* Subnet("ManualLbSubnetA", {
            vpcId: defaultVpc.vpcId,
            cidrBlock: defaultVpc.subnetCidrBlock(236),
            availabilityZone: az1,
          });
          const subnetB = yield* Subnet("ManualLbSubnetB", {
            vpcId: defaultVpc.vpcId,
            cidrBlock: defaultVpc.subnetCidrBlock(237),
            availabilityZone: az2,
          });
          const cluster = yield* Cluster("ManualLbCluster", {
            clusterName: "alchemy-test-ecs-service-manuallb",
          });
          return {
            vpcId: defaultVpc.vpcId,
            subnetAId: subnetA.subnetId.as<string>(),
            subnetBId: subnetB.subnetId.as<string>(),
            clusterArn: cluster.clusterArn.as<string>(),
          };
        }),
      );

      // Create a real (internal) ALB + target group + listener out of band so
      // the target group is associated with a load balancer.
      const loadBalancer = yield* elbv2.createLoadBalancer({
        Name: "alchemy-test-ecs-manuallb",
        Type: "application",
        Scheme: "internal",
        Subnets: [net.subnetAId, net.subnetBId],
      });
      const loadBalancerArn = loadBalancer.LoadBalancers?.[0]?.LoadBalancerArn!;
      // Safety-net finalizers (run LIFO on scope close): listener -> TG -> ALB,
      // so the out-of-band ELBv2 resources are reclaimed even if the body fails.
      yield* Effect.addFinalizer(() =>
        elbv2.deleteLoadBalancer({ LoadBalancerArn: loadBalancerArn }).pipe(Effect.ignore),
      );

      const targetGroup = yield* elbv2.createTargetGroup({
        Name: "alchemy-test-ecs-manuallb",
        VpcId: net.vpcId,
        TargetType: "ip",
        Protocol: "HTTP",
        Port: 80,
      });
      const targetGroupArn = targetGroup.TargetGroups?.[0]?.TargetGroupArn!;
      yield* Effect.addFinalizer(() =>
        elbv2.deleteTargetGroup({ TargetGroupArn: targetGroupArn }).pipe(Effect.ignore),
      );

      const listener = yield* elbv2.createListener({
        LoadBalancerArn: loadBalancerArn,
        Port: 80,
        Protocol: "HTTP",
        DefaultActions: [{ Type: "forward", TargetGroupArn: targetGroupArn }],
      });
      const listenerArn = listener.Listeners?.[0]?.ListenerArn!;
      yield* Effect.addFinalizer(() =>
        elbv2.deleteListener({ ListenerArn: listenerArn }).pipe(Effect.ignore),
      );

      // Re-declare the same networking (idempotent — same logical ids) plus the
      // Service wired to the user-supplied target group.
      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const subnetA = yield* Subnet("ManualLbSubnetA", {
            vpcId: defaultVpc.vpcId,
            cidrBlock: defaultVpc.subnetCidrBlock(236),
            availabilityZone: az1,
          });
          const subnetB = yield* Subnet("ManualLbSubnetB", {
            vpcId: defaultVpc.vpcId,
            cidrBlock: defaultVpc.subnetCidrBlock(237),
            availabilityZone: az2,
          });
          const cluster = yield* Cluster("ManualLbCluster", {
            clusterName: "alchemy-test-ecs-service-manuallb",
          });
          return yield* Service("ManualLbService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 80 },
            desiredCount: 0,
            public: false,
            vpcId: defaultVpc.vpcId,
            subnets: [subnetA.subnetId, subnetB.subnetId],
            loadBalancers: [{ targetGroupArn, containerName: "app", containerPort: 80 }],
            // Duration.Input audit coverage: only valid on services with a
            // load balancer — assert the wire value round-trips as seconds.
            healthCheckGracePeriod: "45 seconds",
          });
        }),
      );

      // No Alchemy-managed ALB.
      expect(service.loadBalancerArn).toBeUndefined();
      expect(service.url).toBeUndefined();

      const described = yield* ecs.describeServices({
        cluster: service.clusterArn,
        services: [service.serviceName],
      });
      const lbs = described.services?.[0]?.loadBalancers ?? [];
      expect(lbs.length).toBe(1);
      expect(lbs[0]?.containerName).toBe("app");
      expect(lbs[0]?.targetGroupArn).toBe(targetGroupArn);

      // Duration.Input round-trip: `"45 seconds"` landed on the wire as 45.
      expect(described.services?.[0]?.healthCheckGracePeriodSeconds).toBe(45);

      // Delete the service first (it references the target group), then tear
      // down the out-of-band ELBv2 resources, then the rest of the stack.
      yield* ecs
        .deleteService({ cluster: service.clusterArn, service: service.serviceName, force: true })
        .pipe(Effect.catch(() => Effect.void));
      yield* elbv2
        .deleteListener({ ListenerArn: listenerArn })
        .pipe(Effect.catch(() => Effect.void));
      yield* elbv2
        .deleteLoadBalancer({ LoadBalancerArn: loadBalancerArn })
        .pipe(Effect.catch(() => Effect.void));
      yield* elbv2
        .deleteTargetGroup({ TargetGroupArn: targetGroupArn })
        .pipe(Effect.catch(() => Effect.void));

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"], timeout: 240_000 },
);

// Regression test for https://github.com/alchemy-run/alchemy/issues/736.
//
// An interrupted first deploy persists the service as `status: "creating"`
// with no attributes — and the Output-valued props (`cluster` passed as a
// resource object, `task`, `vpcId`, `subnets`) do not survive the state
// round-trip: they deserialize as `undefined`. Plan's recovery branch then
// calls `provider.read` with those junk props, which crashed in
// `clusterArnOf(undefined)` and wedged the stack (plan/deploy/destroy all
// build a plan, so there was no CLI escape hatch).
//
// Simulate exactly that state row after a real deploy and assert the next
// deploy recovers: `read` reports "not found", the engine re-drives the
// create, and reconcile converges on the half-created service by name —
// SAME serviceArn, no replacement.
test.provider(
  "recovers a half-created service whose creating-state lost Output-valued props (#736)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const family = "alchemy-test-ecs-service-wedged";
      yield* reclaimTaskDefinitionFamily(family);
      yield* Effect.addFinalizer(() => reclaimTaskDefinitionFamily(family).pipe(Effect.ignore));

      const registered = yield* ecs.registerTaskDefinition({
        family,
        networkMode: "awsvpc",
        requiresCompatibilities: ["FARGATE"],
        cpu: "256",
        memory: "512",
        containerDefinitions: [
          {
            name: "app",
            image: "public.ecr.aws/nginx/nginx:stable",
            essential: true,
            portMappings: [{ containerPort: 80, protocol: "tcp" }],
          },
        ],
      });
      const taskDefinitionArn = registered.taskDefinition?.taskDefinitionArn!;
      const defaultVpc = yield* getDefaultVpc;

      const deployService = () =>
        stack.deploy(
          Effect.gen(function* () {
            const subnet = yield* Subnet("WedgedSubnet", {
              vpcId: defaultVpc.vpcId,
              cidrBlock: defaultVpc.subnetCidrBlock(238),
            });
            const cluster = yield* Cluster("WedgedCluster", {
              clusterName: "alchemy-test-ecs-service-wedged",
            });
            return yield* Service("WedgedService", {
              // Whole resource object, NOT a string ARN — the #736 shape.
              cluster,
              task: { taskDefinitionArn, containerName: "app", port: 80 },
              desiredCount: 0,
              vpcId: defaultVpc.vpcId,
              subnets: [subnet.subnetId],
            });
          }),
        );

      const created = yield* deployService();

      // Rewrite the service's persisted row into the wedged shape an
      // interrupted deploy leaves behind: `creating`, no attributes, and
      // every Output-valued prop lost in the round-trip.
      const state = yield* yield* State;
      const stage = stack.stage;
      const fqns = yield* state.list({ stack: stack.name, stage });
      const rows = yield* Effect.forEach(fqns, (fqn) =>
        state.get({ stack: stack.name, stage, fqn }).pipe(Effect.map((row) => ({ fqn, row }))),
      );
      const wedged = rows.find(
        (r): r is { fqn: string; row: ResourceState } =>
          isResourceState(r.row) && r.row.resourceType === "AWS.ECS.Service",
      );
      if (!wedged) {
        return yield* Effect.die(new Error("no AWS.ECS.Service state row found after deploy"));
      }
      yield* state.set({
        stack: stack.name,
        stage,
        fqn: wedged.fqn,
        value: {
          ...wedged.row,
          status: "creating",
          attr: undefined,
          props: {
            ...wedged.row.props,
            cluster: undefined,
            task: undefined,
            vpcId: undefined,
            subnets: undefined,
          },
        },
      });

      // Before the fix this crashed in plan with
      // `TypeError: undefined is not an object (evaluating 'cluster.clusterArn')`.
      const recovered = yield* deployService();
      expect(recovered.serviceArn).toEqual(created.serviceArn);
      expect(recovered.clusterArn).toEqual(created.clusterArn);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"], timeout: 240_000 },
);

// Regression: the image-owning `ServiceProps` form inherits
// `taskRoleManagedPolicyArns` from `TaskDefinitionConfig`, but reconcile
// used to honor only its sibling `executionRoleManagedPolicyArns` — services
// deployed with task roles silently missing their declared permissions.
// Deploy an image-form service (desiredCount 0, no ingress) declaring an
// AWS-managed policy, verify out of band that the policy is attached to the
// task role, redeploy to prove the attach is idempotent, and verify destroy
// detaches the policy and deletes the role.
test.provider(
  "attaches taskRoleManagedPolicyArns to the task role (image form)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const managedPolicyArn = "arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess";

      const deployService = () =>
        stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* Cluster("TaskRolePolicyCluster", {
              clusterName: "alchemy-test-ecs-service-task-role-policy",
            });
            return yield* Service("TaskRolePolicyService", {
              cluster,
              image: "busybox:stable",
              command: ["sh", "-c", "while true; do sleep 30; done"],
              port: 80,
              desiredCount: 0,
              taskRoleManagedPolicyArns: [managedPolicyArn],
            });
          }),
        );

      const created = yield* deployService();
      const taskRoleName = created.taskRoleName;
      if (!taskRoleName) {
        return yield* Effect.die(new Error("image-form service returned no taskRoleName"));
      }

      const listAttachedArns = iam
        .listAttachedRolePolicies({ RoleName: taskRoleName })
        .pipe(Effect.map((r) => (r.AttachedPolicies ?? []).map((p) => p.PolicyArn)));

      expect(yield* listAttachedArns).toContain(managedPolicyArn);

      // Second deploy re-runs the attach against an already-attached ARN —
      // `attachRolePolicy` is idempotent, so reconcile must not fail.
      const updated = yield* deployService();
      expect(updated.serviceArn).toEqual(created.serviceArn);
      expect(yield* listAttachedArns).toContain(managedPolicyArn);

      yield* stack.destroy();

      // Gone-proof: destroy detached the managed policy and deleted the
      // task role.
      const roleGone = yield* iam.getRole({ RoleName: taskRoleName }).pipe(
        Effect.map(() => false),
        Effect.catchTag("NoSuchEntityException", () => Effect.succeed(true)),
      );
      expect(roleGone).toBe(true);
    }),
  { tags: ["provider:aws", "provider:aws:ecs", "provider:aws:iam", "live"], timeout: 240_000 },
);

// A deploy that creates the service but fails while waiting for it to
// stabilize saves no attributes. Destroying the stack must still remove the
// task definition, roles and log group the service created for itself.
test.provider(
  "destroy removes the task infrastructure of a service that never stabilized",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const failed = yield* stack
        .deploy(
          Effect.gen(function* () {
            const cluster = yield* Cluster("UnstableCluster", {
              clusterName: "alchemy-test-ecs-service-unstable",
            });
            return yield* Service("UnstableService", {
              cluster,
              image: "busybox:stable",
              // The command doesn't exist: no task ever reaches RUNNING.
              command: ["/no-such-command"],
              port: 80,
              desiredCount: 1,
              deploymentStabilizationTimeout: "1 minute",
            });
          }),
        )
        .pipe(Effect.result);
      expect(Result.isFailure(failed)).toBe(true);

      // What the service created, as ECS reports it.
      const described = yield* ecs.describeServices({
        cluster: "alchemy-test-ecs-service-unstable",
        services:
          (yield* ecs.listServices({ cluster: "alchemy-test-ecs-service-unstable" })).serviceArns ??
          [],
      });
      const taskDefinitionArn = described.services?.[0]?.taskDefinition;
      expect(taskDefinitionArn).toBeDefined();
      const { taskDefinition } = yield* ecs.describeTaskDefinition({
        taskDefinition: taskDefinitionArn!,
      });
      const roleNameOf = (arn: string | undefined) => arn?.split("/").pop();
      const taskRoleName = roleNameOf(taskDefinition?.taskRoleArn);
      const executionRoleName = roleNameOf(taskDefinition?.executionRoleArn);
      const logGroupName =
        taskDefinition?.containerDefinitions?.[0]?.logConfiguration?.options?.["awslogs-group"];
      expect(taskRoleName).toBeDefined();
      expect(executionRoleName).toBeDefined();
      expect(logGroupName).toBeDefined();

      yield* stack.destroy();

      const roleGone = (roleName: string) =>
        iam.getRole({ RoleName: roleName }).pipe(
          Effect.map(() => false),
          Effect.catchTag("NoSuchEntityException", () => Effect.succeed(true)),
        );
      expect(yield* roleGone(taskRoleName!)).toBe(true);
      expect(yield* roleGone(executionRoleName!)).toBe(true);
      const groups = yield* logs.describeLogGroups({ logGroupNamePrefix: logGroupName! });
      expect((groups.logGroups ?? []).map((group) => group.logGroupName)).not.toContain(
        logGroupName,
      );
      const definition = yield* ecs.describeTaskDefinition({ taskDefinition: taskDefinitionArn! });
      expect(definition.taskDefinition?.status).not.toBe("ACTIVE");
    }),
  {
    tags: ["provider:aws", "provider:aws:ecs", "provider:aws:iam", "live"],
    timeout: 600_000,
  },
);

// An Effect-native service carries its runtime `exports` as an unevaluated
// Effect. The diff must still reach the image hash, so an edit to a module
// the entrypoint imports plans an update even though no prop changed. Dev
// mode (`ALCHEMY_TEST_DEV=1`) rebuilds from its file watcher instead.
test.provider.skipIf(process.env.ALCHEMY_TEST_DEV === "1")(
  "Effect-native service updates when an imported module changes",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* stack.destroy();

      // Work on a temp copy so editing the source never touches the
      // checked-in fixture. The copy lives under packages/integration-tests/.tmp
      // so its imports resolve exactly like the original's.
      const fixtureDir = yield* cloneFixture(
        yield* path.fromFileUrl(new URL("./fixtures/source-change", import.meta.url)),
        {
          prefix: "alchemy-ecs-service-source-change-",
          tempRoot: yield* path.fromFileUrl(new URL("../../../.tmp", import.meta.url)),
        },
      );
      const marker = path.join(fixtureDir, "marker.ts");
      const entry = path.join(fixtureDir, "service.ts");
      const fixture = yield* Effect.promise(
        () => import(entry) as Promise<typeof import("./fixtures/source-change/service.ts")>,
      );
      const declaration = Effect.gen(function* () {
        yield* fixture.SourceChangeCluster;
        return yield* fixture.SourceChangeService;
      }).pipe(Effect.provide(fixture.default));

      yield* Effect.gen(function* () {
        const created = yield* stack.deploy(declaration);

        expect((yield* stack.plan(declaration)).resources.SourceChangeService?.action).toBe("noop");

        yield* fs.writeFileString(marker, 'export const sourceChangeMarker = "source-v2";\n');
        expect((yield* stack.plan(declaration)).resources.SourceChangeService?.action).toBe(
          "update",
        );

        const updated = yield* stack.deploy(declaration);
        expect(updated.serviceArn).toBe(created.serviceArn);
        expect(updated.code?.hash).not.toBe(created.code?.hash);
        expect(updated.taskDefinitionArn).not.toBe(created.taskDefinitionArn);

        // Out-of-band: the service points at the new revision, which runs
        // the rebuilt image.
        const services = yield* ecs.describeServices({
          cluster: updated.clusterArn,
          services: [updated.serviceName],
        });
        expect(services.services?.[0]?.taskDefinition).toBe(updated.taskDefinitionArn);
        const described = yield* ecs.describeTaskDefinition({
          taskDefinition: updated.taskDefinitionArn,
        });
        expect(described.taskDefinition?.containerDefinitions?.[0]?.image).toBe(updated.imageUri);
        expect(updated.imageUri).not.toBe(created.imageUri);
      }).pipe(Effect.ensuring(fs.remove(fixtureDir, { recursive: true }).pipe(Effect.ignore)));

      yield* stack.destroy();
    }).pipe(Effect.onError(() => stack.destroy().pipe(Effect.ignore))),
  {
    tags: ["provider:aws", "provider:aws:ecs", "provider:docker", "live"],
    timeout: 600_000,
  },
);

// With `earlySuccessCriteria` and DEFERRED source revision cleanup, ECS marks
// a rollout SUCCESSFUL while the old revision's tasks still drain — here they
// can't, because they're under task scale-in protection. DescribeServices
// keeps the deployment IN_PROGRESS with both revisions listed until the old
// task stops, so the update must converge on the SUCCESSFUL service
// deployment instead of failing with `ServiceDidNotStabilize`.
test.provider(
  "update converges with deferred source revision cleanup while old tasks are protected",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const clusterName = "alchemy-test-ecs-service-deferred";
      const deployService = (command: string[]) =>
        stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* Cluster("DeferredCleanupCluster", { clusterName });
            return yield* Service("DeferredCleanupService", {
              cluster,
              image: "busybox:stable",
              command,
              port: 80,
              desiredCount: 1,
              deploymentConfiguration: {
                earlySuccessCriteria: {
                  enable: true,
                  sourceServiceRevisionCleanup: "DEFERRED",
                },
              },
              deploymentStabilizationTimeout: "4 minutes",
            });
          }),
        );

      const unprotect = (tasks: string[]) =>
        tasks.length === 0
          ? Effect.void
          : ecs
              .updateTaskProtection({ cluster: clusterName, tasks, protectionEnabled: false })
              .pipe(Effect.ignore);

      // On failure, unprotect before destroying, or the destroy waits out the
      // protection for the old task to drain.
      let protectedTasks: string[] = [];
      yield* Effect.addFinalizer((exit) =>
        exit._tag === "Success"
          ? Effect.void
          : Effect.suspend(() => unprotect(protectedTasks)).pipe(
              Effect.andThen(stack.destroy()),
              Effect.ignore,
            ),
      );

      const created = yield* deployService(["sh", "-c", "while true; do sleep 30; done"]);

      const oldTasks =
        (yield* ecs.listTasks({ cluster: clusterName, serviceName: created.serviceName }))
          .taskArns ?? [];
      expect(oldTasks.length).toBe(1);
      yield* ecs.updateTaskProtection({
        cluster: clusterName,
        tasks: oldTasks,
        protectionEnabled: true,
        expiresInMinutes: 15,
      });
      protectedTasks = oldTasks;

      // A new command registers a new task definition revision and rolls it out.
      const updated = yield* deployService(["sh", "-c", "while true; do sleep 31; done"]);
      expect(updated.serviceArn).toBe(created.serviceArn);
      expect(updated.taskDefinitionArn).not.toBe(created.taskDefinitionArn);

      // Out of band: the protected old task is still running, so the deploy
      // returned before ECS finished cleaning up the source revision.
      const described = yield* ecs.describeTasks({ cluster: clusterName, tasks: oldTasks });
      expect(described.tasks?.[0]?.lastStatus).toBe("RUNNING");
      const services = yield* ecs.describeServices({
        cluster: clusterName,
        services: [updated.serviceName],
      });
      const primary = services.services?.[0]?.deployments?.find((d) => d.status === "PRIMARY");
      expect(primary?.taskDefinition).toBe(updated.taskDefinitionArn);

      yield* unprotect(oldTasks);
      protectedTasks = [];
      yield* stack.destroy();

      const after = yield* ecs.describeClusters({ clusters: [clusterName] });
      expect((after.clusters ?? []).some((c) => c.status === "ACTIVE")).toBe(false);
    }),
  {
    tags: ["provider:aws", "provider:aws:ecs", "live"],
    timeout: 900_000,
  },
);

// Regression tests for https://github.com/alchemy-run/alchemy/issues/4779.
//
// When `loadBalancer` is set and `securityGroups` is omitted, Alchemy
// manages the security groups. An owned load balancer gets its own group
// (`LoadBalancerSecurityGroup`) that opens only its listener ports — to
// 0.0.0.0/0 when public, to the VPC CIDR when internal
// (`loadBalancer: { public: false }`). The tasks' group
// (`service.securityGroupId`) opens only the container ports, and only to
// the load balancer's security group: the owned one, or the shared
// listener's load balancer groups.
//
// The listener (80) and the container port (3000) differ so the two rules
// stay distinct. The service runs at `desiredCount: 0` with a task
// definition registered out of band, so no task is placed and no image is
// built; only the security-group rules are inspected.
const managedSgIngressRules = (groupId: string) =>
  ec2
    .describeSecurityGroupRules({
      Filters: [{ Name: "group-id", Values: [groupId] }],
    })
    .pipe(Effect.map((r) => (r.SecurityGroupRules ?? []).filter((rule) => !rule.IsEgress)));

const registerManagedSgTaskDefinition = (family: string) =>
  Effect.gen(function* () {
    yield* reclaimTaskDefinitionFamily(family);
    yield* Effect.addFinalizer(() => reclaimTaskDefinitionFamily(family).pipe(Effect.ignore));
    const registered = yield* ecs.registerTaskDefinition({
      family,
      networkMode: "awsvpc",
      requiresCompatibilities: ["FARGATE"],
      cpu: "256",
      memory: "512",
      containerDefinitions: [
        {
          name: "app",
          image: "public.ecr.aws/nginx/nginx:stable",
          essential: true,
          portMappings: [{ containerPort: 3000, protocol: "tcp" }],
        },
      ],
    });
    const taskDefinitionArn = registered.taskDefinition?.taskDefinitionArn;
    if (!taskDefinitionArn) {
      return yield* Effect.die(new Error("registerTaskDefinition returned no task definition ARN"));
    }
    return taskDefinitionArn;
  });

const securityGroupGone = (groupId: string) =>
  ec2.describeSecurityGroups({ GroupIds: [groupId] }).pipe(
    Effect.map((r) => (r.SecurityGroups ?? []).length === 0),
    Effect.catchTag("InvalidGroup.NotFound", () => Effect.succeed(true)),
  );

const onPort = (port: number) => (rule: ec2.SecurityGroupRule) =>
  rule.FromPort === port && rule.ToPort === port;

test.provider(
  "managed security group of a public load balancer admits the listener from anywhere and the container port only from the load balancer group (#4779)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const family = "alchemy-test-ecs-service-managed-sg-public";
      const taskDefinitionArn = yield* registerManagedSgTaskDefinition(family);

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const cluster = yield* Cluster("ManagedSgPublicCluster", {
            clusterName: "alchemy-test-ecs-service-managed-sg-public",
          });
          return yield* Service("ManagedSgPublicService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 3000 },
            desiredCount: 0,
            loadBalancer: { rules: [{ listen: "80/http" }] },
          });
        }),
      );
      const groupId = service.securityGroupId;
      if (!groupId) {
        return yield* Effect.die(new Error("service returned no managed securityGroupId"));
      }

      const described = yield* elbv2.describeLoadBalancers({
        LoadBalancerArns: [service.loadBalancerArn!],
      });
      const lb = described.LoadBalancers?.[0];
      expect(lb?.Scheme).toBe("internet-facing");
      // The owned load balancer has its own security group, separate from the tasks'.
      const lbGroupIds = lb?.SecurityGroups ?? [];
      expect(lbGroupIds).toHaveLength(1);
      const lbGroupId = lbGroupIds[0]!;
      expect(lbGroupId).not.toBe(groupId);

      // The load balancer group opens the listener port to the internet, and
      // nothing else (not the container port).
      const lbIngress = yield* managedSgIngressRules(lbGroupId);
      expect(lbIngress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 80,
          ToPort: 80,
          CidrIpv4: "0.0.0.0/0",
        }),
      ]);

      // The tasks' group is not reachable from the internet and admits the
      // container port only from the load balancer group.
      const ingress = yield* managedSgIngressRules(groupId);
      expect(ingress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(ingress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 3000,
          ToPort: 3000,
          ReferencedGroupInfo: expect.objectContaining({ GroupId: lbGroupId }),
        }),
      ]);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      expect(yield* securityGroupGone(groupId)).toBe(true);
      expect(yield* securityGroupGone(lbGroupId)).toBe(true);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"],
    timeout: 240_000,
  },
);

test.provider(
  "managed security group of an internal load balancer opens the listener to the VPC CIDR and the container port only from the load balancer group (#4779)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const family = "alchemy-test-ecs-service-managed-sg-internal";
      const taskDefinitionArn = yield* registerManagedSgTaskDefinition(family);

      const service = yield* stack.deploy(
        Effect.gen(function* () {
          const cluster = yield* Cluster("ManagedSgInternalCluster", {
            clusterName: "alchemy-test-ecs-service-managed-sg-internal",
          });
          return yield* Service("ManagedSgInternalService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 3000 },
            desiredCount: 0,
            loadBalancer: { public: false, rules: [{ listen: "80/http" }] },
          });
        }),
      );
      const groupId = service.securityGroupId;
      if (!groupId) {
        return yield* Effect.die(new Error("service returned no managed securityGroupId"));
      }

      const described = yield* elbv2.describeLoadBalancers({
        LoadBalancerArns: [service.loadBalancerArn!],
      });
      const lb = described.LoadBalancers?.[0];
      expect(lb?.Scheme).toBe("internal");
      const lbGroupIds = lb?.SecurityGroups ?? [];
      expect(lbGroupIds).toHaveLength(1);
      const lbGroupId = lbGroupIds[0]!;
      expect(lbGroupId).not.toBe(groupId);

      const vpcs = yield* ec2.describeVpcs({ VpcIds: [lb!.VpcId!] });
      const vpcCidr = vpcs.Vpcs?.[0]?.CidrBlock;
      expect(vpcCidr).toBeDefined();

      // The internal load balancer group opens the listener port to the VPC
      // CIDR: not to the internet, and not only to itself.
      const lbIngress = yield* managedSgIngressRules(lbGroupId);
      expect(lbIngress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(lbIngress.filter(onPort(80))).toEqual([
        expect.objectContaining({ IpProtocol: "tcp", CidrIpv4: vpcCidr }),
      ]);
      expect(lbIngress.filter((rule) => rule.ReferencedGroupInfo !== undefined)).toEqual([]);
      expect(lbIngress.filter(onPort(3000))).toEqual([]);

      // The tasks' group is not reachable from the internet and admits the
      // container port only from the load balancer group.
      const ingress = yield* managedSgIngressRules(groupId);
      expect(ingress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(ingress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 3000,
          ToPort: 3000,
          ReferencedGroupInfo: expect.objectContaining({ GroupId: lbGroupId }),
        }),
      ]);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      expect(yield* securityGroupGone(groupId)).toBe(true);
      expect(yield* securityGroupGone(lbGroupId)).toBe(true);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"],
    timeout: 240_000,
  },
);

test.provider(
  "managed security group of a shared listener admits the container port only from the shared load balancer group (#4779)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const family = "alchemy-test-ecs-service-managed-sg-shared";
      const taskDefinitionArn = yield* registerManagedSgTaskDefinition(family);
      const net = yield* getDefaultVpcNetwork;

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const cluster = yield* Cluster("ManagedSgSharedCluster", {
            clusterName: "alchemy-test-ecs-service-managed-sg-shared",
          });
          // The shared ALB, its security group and its listener are owned by
          // the stack, not by the service.
          const albSg = yield* SecurityGroup("SharedAlbSg", {
            vpcId: net.vpcId,
            description: "shared ALB ingress for alchemy ECS managed SG test",
            ingress: [{ ipProtocol: "tcp", fromPort: 80, toPort: 80, cidrIpv4: "0.0.0.0/0" }],
          });
          const alb = yield* LoadBalancer("SharedAlb", {
            type: "application",
            scheme: "internet-facing",
            subnets: net.subnetIds as `subnet-${string}`[],
            securityGroups: [albSg.groupId],
          });
          const listener = yield* Listener("SharedHttp", {
            loadBalancerArn: alb.loadBalancerArn,
            port: 80,
            protocol: "HTTP",
            defaultActions: [
              {
                type: "fixedResponse",
                statusCode: "404",
                contentType: "text/plain",
                messageBody: "no rule",
              },
            ],
          });
          const service = yield* Service("ManagedSgSharedService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 3000 },
            desiredCount: 0,
            loadBalancer: { listener, rules: [{ path: "/*" }] },
          });
          return {
            groupId: service.securityGroupId,
            albGroupId: albSg.groupId.as<string>(),
            albArn: alb.loadBalancerArn.as<string>(),
          };
        }),
      );
      const groupId = deployed.groupId;
      if (!groupId) {
        return yield* Effect.die(new Error("service returned no managed securityGroupId"));
      }
      expect(groupId).not.toBe(deployed.albGroupId);

      // The tasks' group is not reachable from the internet and admits the
      // container port only from the shared ALB's security group.
      const ingress = yield* managedSgIngressRules(groupId);
      expect(ingress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(ingress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 3000,
          ToPort: 3000,
          ReferencedGroupInfo: expect.objectContaining({ GroupId: deployed.albGroupId }),
        }),
      ]);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      expect(yield* securityGroupGone(groupId)).toBe(true);
      expect(yield* securityGroupGone(deployed.albGroupId)).toBe(true);
      const lbs = yield* elbv2.describeLoadBalancers({});
      expect(
        (lbs.LoadBalancers ?? []).filter((lb) => lb.LoadBalancerArn === deployed.albArn),
      ).toEqual([]);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"],
    timeout: 240_000,
  },
);

test.provider(
  "managed security group of an internal load balancer resolves the CIDR of a VPC created in the same stack (#4779)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const family = "alchemy-test-ecs-service-managed-sg-output-vpc";
      const taskDefinitionArn = yield* registerManagedSgTaskDefinition(family);
      // Destroy the stack before the task definition finalizer runs, even if
      // the deployment or an assertion fails.
      yield* Effect.addFinalizer(() => stack.destroy().pipe(Effect.ignore));

      const azResult = yield* ec2.describeAvailabilityZones({});
      const azs =
        azResult.AvailabilityZones?.filter((az) => az.State === "available").flatMap((az) =>
          az.ZoneName ? [az.ZoneName] : [],
        ) ?? [];
      const [az1, az2] = azs;
      expect(az1).toBeTruthy();
      expect(az2).toBeTruthy();

      const vpcCidr = "10.77.0.0/16";
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const vpc = yield* AWS.EC2.Vpc("ManagedSgVpc", { cidrBlock: vpcCidr });
          const subnetA = yield* AWS.EC2.Subnet("ManagedSgSubnetA", {
            vpcId: vpc.vpcId,
            cidrBlock: "10.77.1.0/24",
            availabilityZone: az1,
          });
          const subnetB = yield* AWS.EC2.Subnet("ManagedSgSubnetB", {
            vpcId: vpc.vpcId,
            cidrBlock: "10.77.2.0/24",
            availabilityZone: az2,
          });
          const cluster = yield* Cluster("ManagedSgOutputVpcCluster", {
            clusterName: "alchemy-test-ecs-service-managed-sg-output-vpc",
          });
          const service = yield* Service("ManagedSgOutputVpcService", {
            cluster,
            task: { taskDefinitionArn, containerName: "app", port: 3000 },
            desiredCount: 0,
            vpcId: vpc.vpcId,
            subnets: [subnetA.subnetId, subnetB.subnetId],
            loadBalancer: { public: false, rules: [{ listen: "80/http" }] },
          });
          return {
            groupId: service.securityGroupId,
            loadBalancerArn: service.loadBalancerArn,
            vpcId: vpc.vpcId.as<string>(),
            subnetAId: subnetA.subnetId.as<string>(),
            subnetBId: subnetB.subnetId.as<string>(),
          };
        }),
      );
      const groupId = deployed.groupId;
      if (!groupId) {
        return yield* Effect.die(new Error("service returned no managed securityGroupId"));
      }

      const described = yield* elbv2.describeLoadBalancers({
        LoadBalancerArns: [deployed.loadBalancerArn!],
      });
      const lb = described.LoadBalancers?.[0];
      expect(lb?.Scheme).toBe("internal");
      expect(lb?.VpcId).toBe(deployed.vpcId);
      const lbGroupIds = lb?.SecurityGroups ?? [];
      expect(lbGroupIds).toHaveLength(1);
      const lbGroupId = lbGroupIds[0]!;
      expect(lbGroupId).not.toBe(groupId);

      const vpcs = yield* ec2.describeVpcs({ VpcIds: [deployed.vpcId] });
      expect(vpcs.Vpcs?.[0]?.CidrBlock).toBe(vpcCidr);
      const subnets = yield* ec2.describeSubnets({
        SubnetIds: [deployed.subnetAId, deployed.subnetBId],
      });
      expect(subnets.Subnets ?? []).toHaveLength(2);

      // The internal load balancer opens port 80 only to the new VPC's CIDR.
      const lbIngress = yield* managedSgIngressRules(lbGroupId);
      expect(lbIngress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(lbIngress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 80,
          ToPort: 80,
          CidrIpv4: vpcCidr,
        }),
      ]);

      // The tasks' group admits the container port only from the load
      // balancer's security group.
      const ingress = yield* managedSgIngressRules(groupId);
      expect(ingress.filter((rule) => rule.CidrIpv4 === "0.0.0.0/0")).toEqual([]);
      expect(ingress).toEqual([
        expect.objectContaining({
          IpProtocol: "tcp",
          FromPort: 3000,
          ToPort: 3000,
          ReferencedGroupInfo: expect.objectContaining({ GroupId: lbGroupId }),
        }),
      ]);

      yield* stack.destroy();
      yield* reclaimTaskDefinitionFamily(family);

      expect(yield* securityGroupGone(groupId)).toBe(true);
      expect(yield* securityGroupGone(lbGroupId)).toBe(true);
      yield* assertSubnetGone(deployed.subnetAId);
      yield* assertSubnetGone(deployed.subnetBId);
      yield* assertVpcGone(deployed.vpcId);
      const remainingGroups = yield* ec2.describeSecurityGroups({
        Filters: [{ Name: "vpc-id", Values: [deployed.vpcId] }],
      });
      expect(remainingGroups.SecurityGroups ?? []).toEqual([]);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:ecs", "live"],
    timeout: 240_000,
  },
);
