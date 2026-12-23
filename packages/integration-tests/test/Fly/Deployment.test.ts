import { deploymentPolicy, validateDeployment } from "@alchemy.run/fly/Deployment";
import { isImmutableImage, pinsFromConfig } from "@alchemy.run/fly/DeploymentImages";
import {
  canonicalContainers,
  sameContainers,
  toFlyContainers,
  validateMachineContainers,
} from "@alchemy.run/fly/MachineContainers";
import {
  predecessorShutdown,
  sameChecks,
  sameServices,
  toFlyService,
  toFlyServiceCheck,
} from "@alchemy.run/fly/replicas";
import { expect, it } from "@alchemy.run/test";
import type { FlyMachineConfig } from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";

it.effect(
  "deployment defaults preserve existing behavior",
  () =>
    Effect.gen(function* () {
      const rolling = yield* deploymentPolicy(undefined, undefined);
      expect(rolling.bluegreen).toBe(false);
      expect(rolling.shutdown).toBeUndefined();
      const bluegreen = yield* deploymentPolicy({ strategy: "bluegreen" }, undefined);
      expect(bluegreen.healthTimeoutMs).toBe(60_000);
      expect(bluegreen.shutdown).toEqual({
        signal: "SIGTERM",
        timeout: "30000ms",
        timeoutMs: 30_000,
      });
    }),
  { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
);

it.effect(
  "service intervals honor Fly's one-minute cap without capping named checks",
  () =>
    Effect.sync(() => {
      for (const [requested, effective] of [
        ["75s", "60s"],
        ["1m15s", "60s"],
        ["60s", "60s"],
        ["59.999s", "59.999s"],
      ] as const) {
        const check = { type: "http" as const, port: 80, interval: requested };
        expect(
          toFlyService({ protocol: "tcp", internalPort: 80, checks: [check] }).checks?.[0]
            ?.interval,
        ).toBe(effective);
        expect(toFlyServiceCheck(check).interval).toBe(requested);
      }
    }),
  { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
);

it.effect(
  "check durations compare exactly at nanosecond precision",
  () =>
    Effect.sync(() => {
      const cases: Array<[string | undefined, string | undefined, boolean]> = [
        ["1001ms", "1.001s", true],
        ["1001ms", "1.001000001s", false],
        ["65s", "1m5s", true],
        ["1.s", ".5s500ms", true],
        ["1us", "1µs", true],
        ["1μs", "1000ns", true],
        ["+1.001s", "1001ms", true],
        ["-1.001s", "-1001ms", true],
        ["-1ns", "1ns", false],
        ["0", "0s", true],
        ["-0", "+0s", true],
        ["0.9ns0.9ns", "0ns", true],
        ["9007199254740992ns", "9007199254740993ns", false],
        ["9223372036854775807ns", "9223372036.854775807s", true],
        ["-9223372036854775808ns", "-9223372036.854775808s", true],
        ["9223372036854775808ns", "9223372036.854775808s", false],
        ["-9223372036854775809ns", "-9223372036.854775809s", false],
        ["9223372036854775807ns1ns", "9223372036.854775808s", false],
        ["999999999999999999999999h", "999999999999999999999999h0s", false],
        ["1e3ms", "1s", false],
        ["1s1e3ms", "2s", false],
        ["1d", "24h", false],
        ["1s ", "1s", false],
        ["1s!", "1s?", false],
        ["--1s", "1s", false],
        ["1s-1s", "0s", false],
        ["1", "1ns", false],
        ["", "0s", false],
        [undefined, "0s", false],
      ];
      for (const field of ["interval", "grace_period", "timeout"] as const) {
        for (const [observed, desired, equal] of cases) {
          const left = { type: "http", port: 80, path: "/", [field]: observed };
          const right = { type: "http", port: 80, path: "/", [field]: desired };
          expect(sameChecks({ ready: left }, { ready: right })).toBe(equal);
          expect(
            sameServices(
              [{ internal_port: 80, checks: [left] }],
              [{ internal_port: 80, checks: [right] }],
            ),
          ).toBe(equal);
        }
      }
    }),
  { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
);

it.effect(
  "exact duration parsing preserves shutdown policy validation",
  () =>
    Effect.gen(function* () {
      const policy = yield* predecessorShutdown({
        config: {
          stop_config: { timeout: "1.001s" },
          env: { ALCHEMY_FLY_SHUTDOWN_TIMEOUT_MS: "1001" },
        },
      });
      expect(policy.timeoutMs).toBe(1001);
      for (const timeout of ["0", "0s", "-1s", "+1s", "300.000000001s"]) {
        const error = yield* predecessorShutdown({ config: { stop_config: { timeout } } }).pipe(
          Effect.flip,
        );
        expect(error._tag).toBe("Fly.ShutdownPolicyMismatch");
      }
    }),
  { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
);

for (const timeout of [0, -1, 300_001, Infinity, 0.1]) {
  it.effect(
    `rejects invalid shutdown duration ${timeout}`,
    () =>
      Effect.gen(function* () {
        const error = yield* deploymentPolicy(undefined, { timeout }).pipe(Effect.flip);
        expect(error._tag).toBe("Fly.InvalidDeployment");
      }),
    { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
  );
}

it.effect(
  "S10 S11 rejects unsupported bluegreen configuration before mutation",
  () =>
    Effect.gen(function* () {
      const policy = yield* deploymentPolicy({ strategy: "bluegreen" }, undefined);
      const checks = { ready: { type: "http", port: 80, path: "/" } };
      const cases: Array<[FlyMachineConfig, boolean, boolean]> = [
        [{}, false, false],
        [{ checks }, true, false],
        [{ checks }, false, true],
        [{ checks, auto_destroy: true }, false, false],
        [{ checks, restart: { policy: "no" } }, false, false],
        [{ checks, services: [{ ports: [{ port: 80 }] }] }, false, false],
      ];
      for (const [config, mounted, skip] of cases) {
        const error = yield* validateDeployment(policy, config, mounted, skip).pipe(Effect.flip);
        expect(error._tag).toBe("Fly.InvalidDeployment");
      }
      const signal = yield* deploymentPolicy(undefined, { signal: "SIGQUIT" }, true).pipe(
        Effect.flip,
      );
      expect(signal._tag).toBe("Fly.InvalidDeployment");
    }),
  { tags: ["unit", "provider:fly", "provider:fly:machine", "provider:fly:service", "local"] },
);

it.effect(
  "S06 R05 accepts the finite 300-second boundary without a live sleep",
  () =>
    Effect.gen(function* () {
      const policy = yield* deploymentPolicy(
        { strategy: "bluegreen", healthTimeout: 300_000 },
        { timeout: 300_000 },
      );
      expect(policy.healthTimeoutMs).toBe(300_000);
      expect(policy.shutdown?.timeoutMs).toBe(300_000);
      for (const healthTimeout of [0, -1, 300_001, Infinity, NaN, 0.1]) {
        const error = yield* deploymentPolicy(
          { strategy: "bluegreen", healthTimeout },
          undefined,
        ).pipe(Effect.flip);
        expect(error._tag).toBe("Fly.InvalidDeployment");
      }
    }),
  { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
);

for (const autostop of ["stop", "suspend"] as const) {
  it.effect(
    `S11 accepts ${autostop} instead of silently rejecting idle capacity`,
    () =>
      Effect.gen(function* () {
        const policy = yield* deploymentPolicy({ strategy: "bluegreen" }, undefined);
        yield* validateDeployment(
          policy,
          {
            services: [
              {
                internal_port: 80,
                ports: [{ port: 80 }],
                checks: [{ type: "http", port: 80, path: "/" }],
                autostop,
                autostart: true,
                min_machines_running: 1,
              },
            ],
          },
          false,
        );
      }),
    { tags: ["unit", "provider:fly", "provider:fly:service", "local"] },
  );
}

it.effect(
  "rejects container self-dependencies and dependency cycles while allowing DAGs",
  () =>
    Effect.gen(function* () {
      const digest =
        "docker-hub-mirror.fly.io/library/nginx@sha256:7396be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e";
      const selfDep = yield* validateMachineContainers({
        containers: [{ name: "web", image: digest, dependsOn: [{ name: "web" }] }],
      }).pipe(Effect.flip);
      expect(selfDep).toMatchObject({
        _tag: "Fly.InvalidMachineContainers",
        message: expect.stringContaining("cannot depend on itself"),
      });

      const twoNodeCycle = yield* validateMachineContainers({
        containers: [
          { name: "api", image: digest, dependsOn: [{ name: "worker" }] },
          { name: "worker", image: digest, dependsOn: [{ name: "api" }] },
        ],
      }).pipe(Effect.flip);
      expect(twoNodeCycle).toMatchObject({
        _tag: "Fly.InvalidMachineContainers",
        message: expect.stringContaining("cycle"),
      });

      const threeNodeCycle = yield* validateMachineContainers({
        containers: [
          { name: "a", image: digest, dependsOn: [{ name: "b" }] },
          { name: "b", image: digest, dependsOn: [{ name: "c" }] },
          { name: "c", image: digest, dependsOn: [{ name: "a" }] },
        ],
      }).pipe(Effect.flip);
      expect(threeNodeCycle).toMatchObject({
        _tag: "Fly.InvalidMachineContainers",
        message: expect.stringContaining("cycle"),
      });

      // Diamond DAG must remain valid.
      yield* validateMachineContainers({
        containers: [
          { name: "db", image: digest },
          { name: "cache", image: digest, dependsOn: [{ name: "db", condition: "started" }] },
          {
            name: "api",
            image: digest,
            dependsOn: [
              { name: "cache", condition: "started" },
              { name: "db", condition: "healthy" },
            ],
          },
        ],
      });
    }),
  { tags: ["unit", "provider:fly", "provider:fly:machine", "local"] },
);

it.effect(
  "canonicalizes container healthChecks order across named and unnamed checks",
  () =>
    Effect.sync(() => {
      const digest =
        "docker-hub-mirror.fly.io/library/nginx@sha256:7396be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e";
      const httpCheck = {
        name: "http",
        kind: "readiness" as const,
        interval: 5,
        timeout: 2,
        http: { port: 80, path: "/", method: "GET" },
      };
      const tcpCheck = {
        name: "tcp",
        kind: "liveness" as const,
        interval: 5,
        timeout: 2,
        tcp: { port: 80 },
      };
      const unnamedExec = {
        kind: "readiness" as const,
        interval: 10,
        timeout: 3,
        exec: { command: ["true"] },
      };
      const unnamedTcp = {
        kind: "liveness" as const,
        interval: 10,
        timeout: 3,
        tcp: { port: 8080 },
      };
      const first = toFlyContainers([
        {
          name: "web",
          image: digest,
          healthChecks: [httpCheck, tcpCheck, unnamedExec, unnamedTcp],
        },
      ]);
      const reordered = toFlyContainers([
        {
          name: "web",
          image: digest,
          healthChecks: [unnamedTcp, tcpCheck, unnamedExec, httpCheck],
        },
      ]);
      const mutated = toFlyContainers([
        {
          name: "web",
          image: digest,
          healthChecks: [
            { ...httpCheck, http: { port: 80, path: "/healthz", method: "GET" } },
            tcpCheck,
            unnamedExec,
            unnamedTcp,
          ],
        },
      ]);
      expect(canonicalContainers(first)).toEqual(canonicalContainers(reordered));
      expect(sameContainers(first, reordered)).toBe(true);
      expect(sameContainers(first, mutated)).toBe(false);
    }),
  { tags: ["unit", "provider:fly", "provider:fly:machine", "local"] },
);

it.effect(
  "rejects uppercase sha256 image digests in immutable pin and blue/green validation",
  () =>
    Effect.gen(function* () {
      const lower =
        "docker-hub-mirror.fly.io/library/nginx@sha256:7396be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e";
      const upper =
        "docker-hub-mirror.fly.io/library/nginx@sha256:7396BE67B6F53012A5CF955FA9040619294C25CCACF11E22AF5DE1B572FC756E";
      const mixed =
        "docker-hub-mirror.fly.io/library/nginx@sha256:7396Be67b6f53012a5cf955fa9040619294c25ccacf11e22af5de1b572fc756e";

      expect(isImmutableImage(lower)).toBe(true);
      expect(isImmutableImage(upper)).toBe(false);
      expect(isImmutableImage(mixed)).toBe(false);
      expect(pinsFromConfig({ containers: [{ name: "web", image: lower }] })).toEqual([
        { name: "web", image: lower },
      ]);
      expect(pinsFromConfig({ containers: [{ name: "web", image: upper }] })).toBeUndefined();

      const policy = yield* deploymentPolicy({ strategy: "bluegreen" }, undefined);
      const checks = { ready: { type: "http", port: 80, path: "/" } };
      yield* validateDeployment(
        policy,
        { checks, containers: [{ name: "web", image: lower }] },
        false,
      );
      const error = yield* validateDeployment(
        policy,
        { checks, containers: [{ name: "web", image: upper }] },
        false,
      ).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "Fly.InvalidDeployment",
        message: expect.stringContaining("lowercase"),
      });
    }),
  { tags: ["unit", "provider:fly", "provider:fly:machine", "local"] },
);

it.effect(
  "allows published UDP services in blue/green when readiness checks exist",
  () =>
    Effect.gen(function* () {
      const policy = yield* deploymentPolicy({ strategy: "bluegreen" }, undefined);
      const udpService = {
        protocol: "udp",
        internal_port: 5353,
        ports: [{ port: 5353 }],
      };

      // UDP service paired with top-level Machine readiness check is valid.
      yield* validateDeployment(
        policy,
        {
          services: [udpService],
          checks: { ready: { type: "tcp", port: 8080 } },
        },
        false,
      );

      // UDP service paired with a sibling checked TCP service is valid.
      yield* validateDeployment(
        policy,
        {
          services: [
            udpService,
            {
              protocol: "tcp",
              internal_port: 8080,
              ports: [{ port: 8080 }],
              checks: [{ type: "http", port: 8080, path: "/healthz" }],
            },
          ],
        },
        false,
      );

      // UDP service with no readiness checks anywhere still fails.
      const missingChecks = yield* validateDeployment(
        policy,
        { services: [udpService] },
        false,
      ).pipe(Effect.flip);
      expect(missingChecks).toMatchObject({
        _tag: "Fly.InvalidDeployment",
        message: "Blue/green deployments require readiness checks.",
      });

      // Published TCP service without its own service check still fails even with Machine checks.
      const uncheckedTcp = yield* validateDeployment(
        policy,
        {
          services: [udpService, { protocol: "tcp", internal_port: 80, ports: [{ port: 80 }] }],
          checks: { ready: { type: "tcp", port: 8080 } },
        },
        false,
      ).pipe(Effect.flip);
      expect(uncheckedTcp).toMatchObject({
        _tag: "Fly.InvalidDeployment",
        message:
          "Every published TCP service needs a service health check for blue/green deployment.",
      });
    }),
  { tags: ["unit", "provider:fly", "provider:fly:machine", "provider:fly:service", "local"] },
);
