import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterFly from "@alchemy.run/effect-cluster/Fly";
import * as Fly from "@alchemy.run/fly";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { flyApi } from "../Fly/limit.ts";

const { test } = Test.make({
  limit: flyApi,
  providers: Layer.mergeAll(Fly.providers(), Cluster.providers()),
});

const waitAppGone = (appName: string) =>
  machines.getApp({ app_name: appName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "ClusterFly.Database stores POSTGRES_PASSWORD as an App secret instead of Machine env",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const database = yield* Effect.service(Cluster.Database.Database).pipe(
          Effect.provide(ClusterFly.Database("SecretDb")),
        );
        return { url: database.url };
      });

      const created = yield* stack.deploy(program);
      expect(Redacted.isRedacted(created.url)).toBe(true);
      if (!Redacted.isRedacted(created.url)) {
        return yield* Effect.die(new Error("ClusterFly.Database returned a non-Redacted URL"));
      }
      const rawUrl = Redacted.value(created.url);
      expect(typeof rawUrl).toBe("string");
      if (typeof rawUrl !== "string") {
        return yield* Effect.die(new Error("ClusterFly.Database returned a non-string URL"));
      }

      const parsed = new URL(rawUrl);
      expect(parsed.hostname).toMatch(/\.internal$/);
      expect(parsed.password).toMatch(/^[0-9a-f]{48}$/);
      const appName = parsed.hostname.replace(/\.internal$/, "");

      const appMachines = yield* machines.listMachines({ app_name: appName });
      expect(appMachines).toHaveLength(1);
      const machineId = appMachines[0]?.id;
      expect(machineId).toEqual(expect.any(String));
      if (machineId === undefined) {
        return yield* Effect.die(new Error("ClusterFly.Database Machine has no id"));
      }

      const machine = yield* machines.getMachine({
        app_name: appName,
        machine_id: machineId,
      });
      expect(machine.state).toBe("started");
      expect(machine.config?.env?.POSTGRES_PASSWORD).toBeUndefined();
      expect(JSON.stringify(machine.config ?? {})).not.toContain(parsed.password);
      expect(machine.config?.env).toEqual({
        POSTGRES_DB: "cluster",
        PGDATA: "/var/lib/postgresql/data/pgdata",
      });
      expect(Number(machine.config?.metadata?.["alchemy.min-secrets-version"])).toBeGreaterThan(0);

      const secrets = yield* machines.listSecrets({
        app_name: appName,
        show_secrets: false,
      });
      const passwordSecret = (secrets.secrets ?? []).find(
        (secret) => secret.name === "POSTGRES_PASSWORD",
      );
      expect(passwordSecret).toBeDefined();
      expect(passwordSecret?.digest).toEqual(expect.any(String));
      expect(passwordSecret?.value).toBeUndefined();

      const plan = yield* stack.plan(program);
      expect(plan.resources.SecretDbPasswordSecret?.action).toBe("noop");
      expect(plan.resources.SecretDbPostgres?.action).toBe("noop");
      expect(Object.values(plan.resources).every((entry) => entry.action === "noop")).toBe(true);

      yield* stack.destroy();
      expect(yield* waitAppGone(appName)).toBe("gone");
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
  {
    tags: [
      "provider:cluster",
      "provider:fly",
      "provider:fly:app",
      "provider:fly:machine",
      "provider:fly:secret",
      "live",
    ],
    timeout: 300_000,
  },
);
