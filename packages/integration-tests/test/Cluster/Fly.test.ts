import * as Cluster from "@alchemy.run/effect-cluster";
import * as ClusterFly from "@alchemy.run/effect-cluster/Fly";
import * as Fly from "@alchemy.run/fly";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { flyApi } from "../Fly/limit.ts";
import { checkRunnerState, conformanceTests, hostedConfig, waitForReady } from "./conformance.ts";
import Front from "./fixtures/fly/front.ts";
import { Lives } from "./fixtures/fly/index.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = {
  limit: flyApi,
  providers: Layer.mergeAll(Fly.providers(), Cluster.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterFly", import.meta.url);

let baseUrl = "";

test.provider(
  "Database keeps POSTGRES_PASSWORD in an App secret, and Postgres accepts it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const database = yield* Effect.service(Cluster.Database.Database).pipe(
          Effect.provide(ClusterFly.Database("SecretDb")),
        );
        return { url: database.url };
      });

      const { url } = yield* stack.deploy(program);
      const parsed = new URL(Redacted.value(url as Redacted.Redacted<string>));
      const password = decodeURIComponent(parsed.password);
      const appName = parsed.hostname.replace(/\.internal$/, "");

      const [listed] = yield* machines.listMachines({ app_name: appName });
      const target = { app_name: appName, machine_id: listed!.id! };
      const machine = yield* machines.getMachine(target);
      // The Machine config holds no password: Fly injects it from the vault.
      expect(machine.config?.env).toEqual({
        POSTGRES_DB: "cluster",
        PGDATA: "/var/lib/postgresql/data/pgdata",
      });
      expect(JSON.stringify(machine.config)).not.toContain(password);

      const { secrets } = yield* machines.listSecrets({ app_name: appName, show_secrets: false });
      const secret = secrets?.find((entry) => entry.name === "POSTGRES_PASSWORD");
      expect(secret?.digest).toEqual(expect.any(String));
      expect(secret?.value).toBeUndefined();

      // Over the Machine's private address, where pg_hba asks for a password.
      const connect = (pw: string) =>
        machines.execMachine({
          ...target,
          command: [
            "sh",
            "-c",
            `psql "postgresql://postgres:${encodeURIComponent(pw)}@[$FLY_PRIVATE_IP]:5432/cluster" -tAc "select 1" 2>&1`,
          ],
          timeout: 10,
        });
      const accepted = yield* connect(password).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          times: 20,
          until: (result) => result.exit_code === 0,
        }),
      );
      expect(accepted.stdout?.trim()).toBe("1");
      const rejected = yield* connect("wrong-password");
      expect(rejected.exit_code).not.toBe(0);
      expect(rejected.stdout).toContain("password authentication failed");

      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).every((entry) => entry.action === "noop")).toBe(true);

      yield* stack.destroy();
      const gone = yield* machines.getApp({ app_name: appName }).pipe(
        Effect.as(false),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
        Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (done) => done, times: 10 }),
      );
      expect(gone).toBe(true);
    }),
  {
    tags: [
      "provider:cluster",
      "provider:fly",
      "provider:fly:machine",
      "provider:fly:secret",
      "live",
    ],
    timeout: 300_000,
  },
);

// The Effect Cluster conformance cases, against Postgres on a Fly Machine
// and runners on a Fly Service, called from a Fly Service through the public
// gateways.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Fly (Machine database, Fly Service runners)",
  { tags: ["provider:cluster", "provider:fly", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* Front;
            return { url: front.url };
          }).pipe(Effect.provide(Lives), Effect.provide(hostedConfig)),
        );
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl);
      }),
      { timeout: 1_800_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 1_200_000 });

    test(
      "runner inputs keep hosted configuration and cluster credentials redacted",
      checkRunnerState(sharedStack, ["DefaultPool"]),
    );

    conformanceTests(test as never, { stack: sharedStack, baseUrl: () => baseUrl, kind: "live" });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
  },
);
