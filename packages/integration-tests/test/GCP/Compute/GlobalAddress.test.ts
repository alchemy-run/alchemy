import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as compute from "@distilled.cloud/gcp/compute_v1";
import * as Drift from "alchemy/Drift";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const waitUntilGone = (project: string, address: string) =>
  compute.getGlobalAddresses({ project, address }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a global address",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Compute.GlobalAddress("FrontendIp", {
            description: "alchemy test global address",
            labels: { env: "test" },
          });
        }),
      );

      expect(created.addressName).toEqual(expect.any(String));
      expect(created.address).toEqual(expect.any(String));
      expect(created.addressType).toEqual("EXTERNAL");
      expect(created.labels).toMatchObject({ env: "test" });

      const fetched = yield* compute.getGlobalAddresses({
        project: created.project,
        address: created.addressName,
      });
      expect(fetched.name).toEqual(created.addressName);
      expect(fetched.address).toEqual(created.address);
      expect(fetched.labels?.env).toEqual("test");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Compute.GlobalAddress("FrontendIp", {
            addressName: created.addressName,
            description: "alchemy test global address",
            labels: { env: "prod", role: "frontend" },
          });
        }),
      );

      expect(updated.addressName).toEqual(created.addressName);
      expect(updated.address).toEqual(created.address);
      expect(updated.labels).toMatchObject({ env: "prod", role: "frontend" });

      const fetchedUpdated = yield* compute.getGlobalAddresses({
        project: updated.project,
        address: updated.addressName,
      });
      expect(fetchedUpdated.labels?.env).toEqual("prod");
      expect(fetchedUpdated.labels?.role).toEqual("frontend");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.project, created.addressName);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:compute", "live"], timeout: 90_000 },
);

// #3854: GCP moves `status` to IN_USE and adds the forwarding rule to `users`
// when a load balancer takes the address. That is not drift on the address.
test.provider(
  "drift reads a global address as unchanged after a load balancer takes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const ip = yield* stack.deploy(
        Effect.gen(function* () {
          const ip = yield* GCP.Compute.GlobalAddress("Ip", {});
          const map = yield* GCP.Compute.UrlMap("Web", {
            defaultUrlRedirect: {
              httpsRedirect: true,
              hostRedirect: "example.com",
              stripQuery: false,
            },
          });
          const proxy = yield* GCP.Compute.TargetHttpProxy("Proxy", {
            urlMap: map.urlMapName,
          });
          yield* GCP.Compute.GlobalForwardingRule("Http", {
            ipAddress: ip.address.as<string>(),
            target: proxy.selfLink.as<string>(),
            portRange: "80",
            loadBalancingScheme: "EXTERNAL",
          });
          return ip;
        }),
      );

      const live = yield* compute
        .getGlobalAddresses({ project: ip.project, address: ip.addressName })
        .pipe(
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (address) => address.status === "IN_USE",
            times: 15,
          }),
        );
      expect(live.users ?? []).toHaveLength(1);

      const drift = yield* Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
        Effect.provide(stack.state),
      );
      expect(drift.resources.Ip?.action).toEqual("unchanged");

      yield* stack.destroy();
      expect(yield* waitUntilGone(ip.project, ip.addressName)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:compute", "live"], timeout: 180_000 },
);
