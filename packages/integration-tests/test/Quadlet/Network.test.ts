import * as Quadlet from "@alchemy.run/quadlet";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { podmanExists, podmanNetwork, tags } from "./systemd.ts";

const { test } = Test.make({ providers: Quadlet.providers(), state: inMemoryState() });

const refusedWith = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.as(undefined),
    Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
  );

test.provider(
  "creates a network from typed props, replaces it on a change, and removes it",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-net-${stack.stage}`.toLowerCase();

      const deploy = (options: { subnet: string; label: string }) =>
        Effect.gen(function* () {
          return yield* Quadlet.Network("Net", {
            name,
            subnets: [
              {
                subnet: options.subnet,
                gateway: options.subnet.replace(".0/24", ".1"),
                ipRange: options.subnet.replace(".0/24", ".128/25"),
              },
            ],
            internal: true,
            disableDns: true,
            options: { mtu: "1400", isolate: "true" },
            labels: { stage: options.label },
            scope: "user",
          });
        });
      const initial = { subnet: "10.89.81.0/24", label: "one" };

      yield* stack.destroy();

      const net = yield* stack.deploy(deploy(initial));

      // What Podman applied, not what the file says.
      const created = yield* podmanNetwork(net.objectName);
      expect(created?.internal).toBe(true);
      expect(created?.dns_enabled).toBe(false);
      expect(created?.options).toEqual({ mtu: "1400", isolate: "true" });
      expect(created?.labels?.stage).toBe("one");
      expect(created?.subnets).toEqual([
        {
          subnet: "10.89.81.0/24",
          gateway: "10.89.81.1",
          lease_range: { start_ip: "10.89.81.129", end_ip: "10.89.81.255" },
        },
      ]);
      expect((yield* stack.plan(deploy(initial))).resources.Net?.action).toBe("noop");

      // Quadlet creates the network with `--ignore`, so any typed change, a label included, replaces it.
      expect((yield* stack.plan(deploy({ ...initial, label: "two" }))).resources.Net?.action).toBe(
        "replace",
      );
      yield* stack.deploy(deploy({ subnet: "10.89.82.0/24", label: "two" }));
      const replaced = yield* podmanNetwork(net.objectName);
      expect(replaced?.labels?.stage).toBe("two");
      expect(replaced?.subnets[0]?.subnet).toBe("10.89.82.0/24");

      yield* stack.destroy();
      expect(yield* podmanExists("network", net.objectName)).toBe(false);
    }),
  { tags: tags("network"), timeout: 120_000 },
);

test.provider(
  "refuses subnets whose gateways Podman would pair with the wrong subnet",
  (stack) =>
    Effect.gen(function* () {
      const name = `alchemy-test-quadlet-net-pair-${stack.stage}`.toLowerCase();
      yield* stack.destroy();

      // Podman pairs repeated `Subnet=` and `Gateway=` lines by position: one gateway for two
      // subnets would attach to the first.
      const refusal = yield* refusedWith(
        stack.deploy(
          Quadlet.Network("Net", {
            name,
            subnets: [
              { subnet: "10.89.83.0/24" },
              { subnet: "10.89.84.0/24", gateway: "10.89.84.1" },
            ],
            scope: "user",
          }),
        ),
      );
      expect(refusal).toContain("QuadletPropsError");
      expect(refusal).toContain("set 'gateway' on every subnet, or on none");
      expect(yield* podmanExists("network", `systemd-${name}`)).toBe(false);

      yield* stack.destroy();
    }),
  { tags: tags("network"), timeout: 60_000 },
);
