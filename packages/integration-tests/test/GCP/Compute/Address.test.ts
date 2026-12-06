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

const waitUntilGone = (project: string, region: string, addressName: string) =>
  compute.getAddresses({ project, region, address: addressName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a regional address",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Compute.Address("Ingress", {
            region: "us-central1",
            labels: { env: "test" },
          });
        }),
      );

      expect(created.addressName).toEqual(expect.any(String));
      expect(created.address).toEqual(expect.any(String));
      expect(created.region).toEqual("us-central1");
      expect(created.addressType).toEqual("EXTERNAL");
      expect(created.networkTier).toEqual("PREMIUM");
      expect(created.labels).toMatchObject({ env: "test" });

      const fetched = yield* compute.getAddresses({
        project: created.project,
        region: created.region,
        address: created.addressName,
      });
      expect(fetched.name).toEqual(created.addressName);
      expect(fetched.address).toEqual(created.address);
      expect(fetched.labels?.env).toEqual("test");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Compute.Address("Ingress", {
            addressName: created.addressName,
            region: "us-central1",
            labels: { env: "prod", role: "ingress" },
          });
        }),
      );

      expect(updated.addressName).toEqual(created.addressName);
      expect(updated.address).toEqual(created.address);
      expect(updated.labels).toMatchObject({ env: "prod", role: "ingress" });

      const fetchedUpdated = yield* compute.getAddresses({
        project: updated.project,
        region: updated.region,
        address: updated.addressName,
      });
      expect(fetchedUpdated.labels?.env).toEqual("prod");
      expect(fetchedUpdated.labels?.role).toEqual("ingress");

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.project, created.region, created.addressName);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:compute", "live"], timeout: 90_000 },
);

// #3854: GCP moves `status` to IN_USE and adds the forwarding rule to `users`
// when a rule takes the address. That is not drift on the address.
test.provider(
  "drift reads an address as unchanged after a forwarding rule takes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const ip = yield* stack.deploy(
        Effect.gen(function* () {
          const ip = yield* GCP.Compute.Address("Ip", { region: "us-central1" });
          const pool = yield* GCP.Compute.TargetPool("Pool", { region: "us-central1" });
          yield* GCP.Compute.ForwardingRule("Rule", {
            region: "us-central1",
            ipAddress: ip.address.as<string>(),
            target: pool.selfLink.as<string>(),
            ipProtocol: "TCP",
            portRange: "80",
          });
          return ip;
        }),
      );

      const live = yield* compute
        .getAddresses({ project: ip.project, region: ip.region, address: ip.addressName })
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
      expect(yield* waitUntilGone(ip.project, ip.region, ip.addressName)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:compute", "live"], timeout: 180_000 },
);
