import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Convex from "@alchemy.run/convex/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as ecs from "@distilled.cloud/aws/ecs";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import { convexNetworks } from "./limit.ts";
import {
  assertRuntime,
  BACKEND_IMAGE,
  DelegatedZone,
  domainFor,
  listMessages,
  selfHostedApp,
  serviceGone,
  skipSlow,
  testZoneId,
} from "./support.ts";

const { test } = Test.make({
  limit: convexNetworks,
  providers: Layer.mergeAll(Convex.providers(), Cloudflare.providers()),
});

interface Place {
  readonly domain: string;
  readonly parentZoneId: string;
}

const app = (
  place: Place,
  rootDir: string,
  RUST_LOG: string,
  compute: Convex.OwnedBackendProps["compute"] = { type: "ec2", instanceType: "t4g.small" },
) =>
  Effect.gen(function* () {
    const zone = yield* DelegatedZone(place.parentZoneId, place.domain);
    const backend = yield* Convex.Backend("Backend", {
      image: BACKEND_IMAGE,
      domain: {
        cloud: `cloud.${place.domain}`,
        site: `site.${place.domain}`,
        hostedZoneId: zone.hostedZoneId,
      },
      db: { engine: "sqlite" },
      compute,
      deletionProtection: false,
      env: { RUST_LOG },
    });
    yield* Convex.Functions("Functions", { backend, rootDir });
    return backend;
  });

// One long test, because each deploy costs minutes. Each run takes two of the five
// certificates Let's Encrypt gives a host in a week.
test.provider.skipIf(skipSlow)(
  "sqlite backend end to end on one EC2 instance",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const rootDir = yield* selfHostedApp("backend-ec2");
      const place = {
        domain: yield* domainFor("ec2", stack.stage),
        parentZoneId: yield* testZoneId,
      };

      const backend = yield* stack.deploy(app(place, rootDir, "info"));
      const cluster = backend.service.clusterArn;
      yield* assertRuntime({
        url: backend.url,
        siteUrl: backend.siteUrl,
        text: "written through Caddy",
        holdSocketSeconds: 70,
      });

      // Port 80 only redirects.
      const http = yield* HttpClient.HttpClient;
      const redirect = yield* http
        .get(`http://cloud.${place.domain}/version`)
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
      expect(redirect.status).toBe(308);
      expect(redirect.headers.location).toMatch(/^https:\/\//);

      // The instance is closed but for HTTP and HTTPS, and there's no NAT gateway.
      const { Reservations } = yield* ec2.describeInstances({
        InstanceIds: [backend.dataRevision!],
      });
      const instance = Reservations![0]!.Instances![0]!;
      expect(instance.MetadataOptions?.HttpPutResponseHopLimit).toBe(1);
      expect(instance.MetadataOptions?.HttpTokens).toBe("required");
      const { SecurityGroups } = yield* ec2.describeSecurityGroups({
        GroupIds: instance.SecurityGroups!.map((group) => group.GroupId!),
      });
      const ports = SecurityGroups!.flatMap((group) => group.IpPermissions ?? []);
      expect(ports.map((rule) => [rule.FromPort, rule.ToPort]).sort()).toEqual([
        [443, 443],
        [80, 80],
      ]);
      const { NatGateways } = yield* ec2.describeNatGateways({
        Filter: [{ Name: "vpc-id", Values: [instance.VpcId!] }],
      });
      expect(NatGateways ?? []).toEqual([]);

      // A new task keeps the instance, the data and the functions.
      const before = yield* ecs.listTasks({ cluster, serviceName: backend.service.serviceName });
      const redeployed = yield* stack.deploy(app(place, rootDir, "warn"));
      const after = yield* ecs.listTasks({ cluster, serviceName: backend.service.serviceName });
      expect(after.taskArns).not.toEqual(before.taskArns);
      expect(redeployed.dataRevision).toBe(backend.dataRevision);
      expect(yield* listMessages(redeployed.url)).toContain("written through Caddy");

      // Moving to Fargate fails before it touches anything.
      const moved = yield* stack
        .deploy(app(place, rootDir, "warn", { type: "fargate" }))
        .pipe(Effect.result);
      expect(Result.isFailure(moved)).toBe(true);
      if (Result.isFailure(moved)) expect(moved.failure._tag).toBe("ComputeChanged");
      expect(yield* listMessages(redeployed.url)).toContain("written through Caddy");

      // So does an instance type that doesn't exist: the instance isn't deleted first.
      const unknown = yield* stack
        .deploy(app(place, rootDir, "warn", { type: "ec2", instanceType: "t4g.bogus" }))
        .pipe(Effect.result);
      expect(Result.isFailure(unknown)).toBe(true);
      expect(yield* listMessages(redeployed.url)).toContain("written through Caddy");

      // ECS refuses a resized instance, so a new type gets a new one at the same
      // address. The functions are pushed to its empty database.
      const resized = yield* stack.deploy(
        app(place, rootDir, "warn", { type: "ec2", instanceType: "t4g.medium" }),
      );
      expect(resized.dataRevision).not.toBe(backend.dataRevision);
      yield* assertRuntime({
        url: resized.url,
        siteUrl: resized.siteUrl,
        text: "written after resizing",
      });

      yield* stack.destroy();
      expect(yield* serviceGone(cluster, backend.service.serviceArn)).toBe(true);
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.ignore))),
  {
    tags: ["provider:convex", "provider:convex:backend", "provider:aws", "live"],
    timeout: 2_400_000,
  },
);
