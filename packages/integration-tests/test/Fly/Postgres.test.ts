import * as Fly from "@alchemy.run/fly";
import { assert, expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as mpg from "@distilled.cloud/fly-io/mpg";
import * as Provider from "alchemy/Provider";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { isResourceState, State } from "alchemy/State/State";
import { makeSealingCodec, StateEncryption } from "alchemy/State/StateEncryption";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import PostgresApi, { Db } from "./fixtures/postgres-api.ts";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

type ConnectionUriKey = "connectionUri" | "pooledConnectionUri";

const connectionUriKeys: ReadonlyArray<ConnectionUriKey> = ["connectionUri", "pooledConnectionUri"];

// Compares hosts, so a failing assertion never prints the password.
const hostOf = (uri: Redacted.Redacted<string>) => new URL(Redacted.value(uri)).hostname;

const isEmptyRedacted = (uri: unknown) => Redacted.isRedacted(uri) && Redacted.value(uri) === "";

const addressOf = (stack: Test.ScratchStack, fqn: string) => ({
  stack: stack.name,
  stage: stack.stage,
  fqn,
});

const readRow = Effect.fn(
  function* (stack: Test.ScratchStack, fqn: string) {
    const stateService = yield* State;
    const state = yield* stateService;
    const row = yield* state.get(addressOf(stack, fqn));
    assert(isResourceState(row) && row.attr !== undefined);
    return { state, row, attr: row.attr };
  },
  (effect, stack) => effect.pipe(Effect.provide(stack.state)),
);

const expectSealedRow = Effect.fn(function* (
  stack: Test.ScratchStack,
  fqn: string,
  password: string,
) {
  const { row, attr } = yield* readRow(stack, fqn);
  expect(Redacted.isRedacted(attr.connectionUri)).toBe(true);
  expect(Redacted.isRedacted(attr.pooledConnectionUri)).toBe(true);
  const sealed = yield* Effect.gen(function* () {
    const encryption = yield* StateEncryption;
    return yield* makeSealingCodec(encryption).encode(addressOf(stack, fqn), row);
  }).pipe(Effect.provide(passphraseEncryption({ passphrase: Redacted.make("test") })));
  expect(sealed.includes(password)).toBe(false);
  expect(sealed).toContain(attr.clusterId);
});

const writeLegacyRow = Effect.fn(function* (
  stack: Test.ScratchStack,
  fqn: string,
  password: string,
  plain: ReadonlyArray<ConnectionUriKey>,
) {
  const { state, row, attr } = yield* readRow(stack, fqn);
  const legacy = { ...attr };
  for (const key of connectionUriKeys) {
    const value = reveal(attr[key] as string | Redacted.Redacted<string>);
    legacy[key] = plain.includes(key) ? value : Redacted.make(value);
  }
  yield* state.set({ ...addressOf(stack, fqn), value: { ...row, attr: legacy } });
  const { attr: written } = yield* readRow(stack, fqn);
  for (const key of connectionUriKeys) {
    const isPlain = plain.includes(key);
    expect(Redacted.isRedacted(written[key])).toBe(!isPlain);
    if (isPlain) expect(String(written[key]).includes(password)).toBe(true);
  }
});

const waitUntilClusterGone = (clusterId: string) =>
  mpg.getClusterById({ id: clusterId }).pipe(
    Effect.map((res) =>
      res.data === undefined || res.data.status === "deleted"
        ? ("gone" as const)
        : ("found" as const),
    ),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const waitUntilReady = (clusterId: string) =>
  mpg.getClusterById({ id: clusterId }).pipe(
    Effect.map((res) => res.data?.status),
    Effect.catchTag("NotFound", () => Effect.succeed(undefined)),
    Effect.repeat({
      schedule: Schedule.spaced("5 seconds"),
      until: (status) => status === "ready" || status === "error",
      times: 24,
    }),
  );

const waitUntilAppGone = (appName: string) =>
  machines.getApp({ app_name: appName }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const secretNames = (appName: string) =>
  machines
    .listSecrets({
      app_name: appName,
      show_secrets: false,
    })
    .pipe(
      Effect.map((res) => (res.secrets ?? []).map((secret) => secret.name)),
      Effect.catchTag(["NotFound", "Forbidden"], () =>
        Effect.succeed([] as Array<string | undefined>),
      ),
    );

// Every case deploys its own stack, so they run concurrently; the flyApi limit
// caps the load on Fly.
describe.concurrent("Postgres", () => {
  test.provider(
    "createCluster with an invalid region is a typed BadRequest",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const orgSlug = yield* Fly.currentOrgSlug();
        const error = yield* mpg
          .createCluster({
            org_slug: orgSlug,
            name: "alchemy-mpg-invalid-region",
            region: "not-a-region",
            plan: "basic",
            storage_in_gb: 10,
          })
          .pipe(Effect.flip);

        expect(error._tag).toEqual("BadRequest");
        expect(error.message).toEqual("region is invalid");

        yield* stack.destroy();
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:postgres", "live"], timeout: 90_000 },
  );

  test.provider(
    "create, attach, list, and destroy a managed postgres cluster",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const program = Effect.gen(function* () {
          const app = yield* Fly.App("MpgSite");
          const db = yield* Fly.Postgres("Db", {
            region: "iad",
            plan: "basic",
            volumeSizeGb: 10,
          });
          return { app, db };
        });
        const created = yield* stack.deploy(program);
        yield* expectFound(Fly.Postgres.lookup({ name: created.db.name }), created.db, {
          // Migrations are this stack's record, not Fly's.
          ignore: ["migrationsDir", "migrationsTable", "migrationsHashes", "importHashes"],
        });

        expect(created.db.clusterId).toEqual(expect.any(String));
        expect(created.db.clusterId.length).toBeGreaterThan(0);
        expect(created.db.name).toEqual(expect.any(String));
        expect(created.db.region).toEqual("iad");
        expect(created.db.plan).toEqual("basic");
        expect(Redacted.isRedacted(created.db.connectionUri)).toBe(true);
        expect(Redacted.isRedacted(created.db.pooledConnectionUri)).toBe(true);
        expect(hostOf(created.db.connectionUri)).toMatch(/^direct\./);
        expect(hostOf(created.db.pooledConnectionUri)).toMatch(/^pgbouncer\./);

        const password = new URL(Redacted.value(created.db.pooledConnectionUri)).password;
        assert(password.length > 0);
        yield* expectSealedRow(stack, "Db", password);

        const status = yield* waitUntilReady(created.db.clusterId);
        expect(status).toEqual("ready");

        const fetched = yield* mpg.getClusterById({
          id: created.db.clusterId,
        });
        expect(fetched.data?.id).toEqual(created.db.clusterId);
        expect(fetched.data?.name).toEqual(created.db.name);
        expect(fetched.data?.region).toEqual("iad");
        expect(fetched.data?.status).toEqual("ready");

        const noopPlan = yield* stack.plan(program);
        expect(noopPlan.resources["Db"]?.action).toEqual("noop");

        const updated = yield* stack.deploy(program);
        expect(updated.db.clusterId).toEqual(created.db.clusterId);
        expect(updated.db.name).toEqual(created.db.name);
        expect(Redacted.isRedacted(updated.db.connectionUri)).toBe(true);
        expect(Redacted.isRedacted(updated.db.pooledConnectionUri)).toBe(true);
        expect(hostOf(updated.db.connectionUri)).toMatch(/^direct\./);
        expect(hostOf(updated.db.pooledConnectionUri)).toMatch(/^pgbouncer\./);

        // State written before the URIs were Redacted holds plain strings. The
        // next deploy re-observes the cluster and seals both without replacing.
        yield* writeLegacyRow(stack, "Db", password, ["connectionUri", "pooledConnectionUri"]);
        const upgradePlan = yield* stack.plan(program);
        expect(upgradePlan.resources["Db"]?.action).toEqual("update");
        const resealed = yield* stack.deploy(program);
        expect(resealed.db.clusterId).toEqual(created.db.clusterId);
        expect(resealed.db.name).toEqual(created.db.name);
        yield* expectSealedRow(stack, "Db", password);
        const postResealPlan = yield* stack.plan(program);
        expect(postResealPlan.resources["Db"]?.action).toEqual("noop");

        // Either plain URI alone is enough to plan the re-seal update.
        yield* writeLegacyRow(stack, "Db", password, ["connectionUri"]);
        const directPlainPlan = yield* stack.plan(program);
        expect(directPlainPlan.resources["Db"]?.action).toEqual("update");
        yield* writeLegacyRow(stack, "Db", password, ["pooledConnectionUri"]);
        const pooledPlainPlan = yield* stack.plan(program);
        expect(pooledPlainPlan.resources["Db"]?.action).toEqual("update");

        const provider = yield* Provider.findProvider(Fly.Postgres);
        const all = yield* provider.list();
        const listed = all.find((row) => row.clusterId === created.db.clusterId);
        expect(listed).toBeDefined();
        expect(listed?.name).toEqual(created.db.name);
        expect(listed?.region).toEqual("iad");
        expect(isEmptyRedacted(listed?.connectionUri)).toBe(true);
        expect(isEmptyRedacted(listed?.pooledConnectionUri)).toBe(true);

        yield* stack.destroy();

        const clusterGone = yield* waitUntilClusterGone(created.db.clusterId);
        expect(clusterGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(created.app.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:machine",
        "provider:fly:postgres",
        "live",
      ],
      timeout: 180_000,
    },
  );

  test.provider(
    "a Service connects and SELECTs through ConnectPostgres",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const db = yield* Db;
            const api = yield* PostgresApi;
            return { db, api };
          }),
        );

        expect(deployed.db.clusterId).toEqual(expect.any(String));
        expect(deployed.api.ownsApp).toBe(true);
        expect(deployed.api.url).toEqual(`https://${deployed.api.appName}.fly.dev`);

        const names = yield* secretNames(deployed.api.appName);
        expect(names).toContain("DATABASE_URL");
        expect(names).toContain("DIRECT_DATABASE_URL");

        const directSecret = deployed.api.secrets?.Db_connectionUri?.name;
        const pooledSecret = deployed.api.secrets?.Db_pooledConnectionUri?.name;
        expect(directSecret).toMatch(/^ALCHEMY_[0-9A-F]{8}_Db_connectionUri$/);
        expect(pooledSecret).toMatch(/^ALCHEMY_[0-9A-F]{8}_Db_pooledConnectionUri$/);
        expect(names).toEqual(expect.arrayContaining([directSecret, pooledSecret]));

        const machine = yield* machines.getMachine({
          app_name: deployed.api.appName,
          machine_id: deployed.api.machineId,
        });
        expect(machine.config?.env?.Db_connectionUri).toBeUndefined();
        expect(machine.config?.env?.Db_pooledConnectionUri).toBeUndefined();
        const password = new URL(Redacted.value(deployed.db.pooledConnectionUri)).password;
        assert(password.length > 0);
        expect(JSON.stringify(machine.config?.env ?? {}).includes(password)).toBe(false);
        expect(machine.config?.processes?.[0]).toEqual(
          expect.objectContaining({
            ignore_app_secrets: true,
            secrets: expect.arrayContaining([
              { env_var: "Db_connectionUri", name: directSecret },
              { env_var: "Db_pooledConnectionUri", name: pooledSecret },
            ]),
          }),
        );

        yield* Effect.logInfo("ConnectPostgres deployed", {
          url: deployed.api.url,
          machineId: deployed.api.machineId,
          state: deployed.api.state,
        });

        class NotReady extends Data.TaggedError("NotReady")<{
          status: number;
          body?: unknown;
        }> {
          override get message() {
            return this.body === undefined
              ? `status ${this.status}`
              : `status ${this.status}: ${JSON.stringify(this.body)}`;
          }
        }

        const diagnose = Effect.gen(function* () {
          const appName = deployed.api.appName;
          const machineId = deployed.api.machineId;
          const machine = yield* machines.getMachine({
            app_name: appName,
            machine_id: machineId,
          });
          const events = yield* machines.listMachineEvents({
            app_name: appName,
            machine_id: machineId,
            limit: 20,
          });
          const listed = yield* machines.listMachineProcesses({
            app_name: appName,
            machine_id: machineId,
          });
          const processes = (Array.isArray(listed) ? listed : []).filter(
            (proc) => typeof proc.command === "string" && proc.command.length > 0,
          );
          const ips = yield* machines.listAppIPAssignments({
            app_name: appName,
          });
          const exec = yield* machines
            .execMachine({
              app_name: appName,
              machine_id: machineId,
              command: [
                "bun",
                "-e",
                "const r = await fetch('http://127.0.0.1:3000/ping'); console.log(r.status, await r.text())",
              ],
              timeout: 10,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.succeed({
                  stdout: undefined,
                  stderr: String(cause),
                  exit_code: -1,
                }),
              ),
            );
          yield* Effect.logError("ConnectPostgres HTTP diagnose", {
            state: machine.state,
            checks: machine.checks,
            events,
            processes,
            ips,
            exec,
          });
        }).pipe(Effect.ignore);

        const getJson = (path: string) =>
          HttpClient.get(`${deployed.api.url}${path}`).pipe(
            Effect.flatMap((res) =>
              res.json.pipe(
                Effect.flatMap((body) =>
                  res.status === 200
                    ? Effect.succeed(body as { ok?: boolean; rows?: unknown })
                    : Effect.fail(new NotReady({ status: res.status, body })),
                ),
              ),
            ),
            Effect.timeoutOrElse({
              duration: "8 seconds",
              orElse: () => Effect.fail(new NotReady({ status: 0 })),
            }),
            Effect.retry({
              while: (e) =>
                e._tag === "NotReady" &&
                (e.status === 0 || e.status === 404 || e.status === 502 || e.status === 503),
              schedule: Schedule.spaced("3 seconds"),
              times: 8,
            }),
            Effect.timeout("60 seconds"),
            Effect.tapError(() => diagnose),
          );

        const ping = yield* getJson("/ping");
        expect(ping.ok).toEqual(true);

        for (const path of ["/health", "/direct"]) {
          const health = yield* getJson(path);
          const executed = health.rows;
          const list = Array.isArray(executed)
            ? executed
            : executed !== null &&
                typeof executed === "object" &&
                Array.isArray((executed as { rows?: unknown }).rows)
              ? (executed as { rows: unknown[] }).rows
              : [];
          const first = list[0] as { ok?: unknown } | undefined;
          expect(Number(first?.ok)).toEqual(1);
        }

        yield* stack.destroy();

        const clusterGone = yield* waitUntilClusterGone(deployed.db.clusterId);
        expect(clusterGone).toEqual("gone");
        const appGone = yield* waitUntilAppGone(deployed.api.appName);
        expect(appGone).toEqual("gone");
      }).pipe(logLevel),
    {
      tags: [
        "provider:fly",
        "provider:fly:app",
        "provider:fly:ipassignment",
        "provider:fly:machine",
        "provider:fly:postgres",
        "provider:fly:service",
        "live",
      ],
      timeout: 300_000,
    },
  );
});
