import { Docker, dockerLive } from "@alchemy.run/docker";
import * as Domain from "@alchemy.run/domain";
import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster";
import { TABLE } from "@alchemy.run/effect-cluster/ObjectHost";
import * as Runner from "@alchemy.run/effect-cluster/Runner";
import { describe, expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { findAvailablePort } from "../Docker/Runtime.ts";

class Incremented extends Domain.Event("Incremented", {}) {}

class Increment extends Domain.Command("Increment", {
  input: { id: Schema.String },
  events: [Incremented],
}) {}

class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  commands: [Increment],
  keyOf: (command) => command.id,
  decide: { Increment: () => [new Incremented({})] },
  evolve: { Incremented: (state) => ({ count: state.count + 1 }) },
}) {}

class Counting extends Domain.Model("Counting", { aggregates: [Counter] }) {}

const Model = Counting.layer(Layer.empty).pipe(Layer.provide(DomainCluster.layerEntities()));

/** The model as a runner hosts it. */
const CountingRunner = Model.pipe(Layer.provide(Cluster.layerRunner("Counting")));

const TOKEN = "unmanaged-test-token";

/** Postgres on a free port, removed with the scope. */
const postgres = Effect.gen(function* () {
  const docker = yield* Docker;
  const port = yield* findAvailablePort();
  const name = `alchemy-test-unmanaged-pg-${port}`;
  yield* Effect.addFinalizer(() => docker.run(["rm", "-f", name]).pipe(Effect.ignore));
  yield* docker.run([
    "run",
    "-d",
    "--name",
    name,
    "-p",
    `127.0.0.1:${port}:5432`,
    "-e",
    "POSTGRES_PASSWORD=test",
    "-e",
    "POSTGRES_DB=cluster",
    "postgres:17-alpine",
  ]);
  /** Run `sql` in the database, through the container's own `psql`. */
  const psql = (sql: string) =>
    docker.run([
      "exec",
      name,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-d",
      "cluster",
      "-tA",
      "-c",
      sql,
    ]);
  // Postgres restarts once after its first start: it takes connections over TCP only once it is up.
  yield* psql("select 1").pipe(
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
  );
  return { port, url: `postgres://postgres:test@127.0.0.1:${port}/cluster`, psql };
});

type Database = Effect.Success<typeof postgres>;

/**
 * Launch a runner on `launch` with `databaseUrl`, send three commands to the
 * model from a client that knows only the gateway, and return the versions
 * the runner answered with.
 */
const roundTrip = (databaseUrl: string, launch: typeof Runner.launch) =>
  Effect.gen(function* () {
    const gatewayPort = yield* findAvailablePort();
    const runnerPort = yield* findAvailablePort();
    const settings = Runner.layerSettings({
      databaseUrl: Redacted.make(databaseUrl),
      gatewayToken: Redacted.make(TOKEN),
      gatewayPort,
      port: runnerPort,
      host: "127.0.0.1",
      listenHost: "127.0.0.1",
      shardGroup: "unmanaged",
    });
    // The runner: a process of its own in a deployment, launched in this scope here.
    yield* launch(CountingRunner).pipe(Effect.provide(settings), Effect.forkScoped);
    const gateway = `http://127.0.0.1:${gatewayPort}`;
    const http = yield* HttpClient.HttpClient;
    yield* http
      .get(`${gateway}/health`)
      .pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }));

    // The caller: no database, no stack, only the gateway's URL and token.
    const CountingClient = Model.pipe(
      Layer.provide(
        Cluster.layerClient("Counting").pipe(
          Layer.provide(Cluster.Gateway.layer({ url: gateway, token: Redacted.make(TOKEN) })),
        ),
      ),
    );
    return yield* Effect.gen(function* () {
      const counter = yield* Counter;
      const sent = [];
      for (let n = 0; n < 3; n++) {
        sent.push((yield* counter.send(new Increment({ id: "visits" }))).version);
      }
      return sent;
    }).pipe(Effect.provide(CountingClient));
  });

const platform = Layer.mergeAll(
  Layer.provideMerge(dockerLive(), NodeServices.layer),
  FetchHttpClient.layer,
);

/** A role that may read and write the tables of `public`, and create none. */
const createRunnerRole = (database: Database) =>
  database.psql(
    [
      "create role runner login password 'runner'",
      "grant connect on database cluster to runner",
      "grant usage on schema public to runner",
      "alter default privileges in schema public grant select, insert, update, delete on tables to runner",
      "alter default privileges in schema public grant usage, select on sequences to runner",
    ].join("; "),
  );

describe(
  "Effect Cluster runners deployed outside Alchemy",
  { tags: ["local", "provider:cluster", "provider:cluster:unmanaged", "provider:docker"] },
  () => {
    it.live(
      "a runner and a client given their settings as Layers host a model on a database you run",
      () =>
        Effect.gen(function* () {
          const database = yield* postgres;
          expect(yield* roundTrip(database.url, Runner.launch)).toEqual([1, 2, 3]);

          // The state is rows of the database you run, written by the runner.
          const rows = yield* database.psql(`select count(*) from ${TABLE}`);
          expect(Number(rows.stdout.trim())).toBeGreaterThan(0);
        }).pipe(Effect.provide(platform)),
      { timeout: 90_000 },
    );

    it.live(
      "a job migrates the database and a runner that may not create tables hosts the model",
      () =>
        Effect.gen(function* () {
          const database = yield* postgres;
          yield* createRunnerRole(database);
          const runnerUrl = `postgres://runner:runner@127.0.0.1:${database.port}/cluster`;

          // The runner's role really can't create a table.
          const denied = yield* database
            .psql("set role runner; create table nope (id int)")
            .pipe(Effect.flip);
          expect(JSON.stringify(denied)).toContain("permission denied");

          // The job, with the owner's rights, before the rollout.
          yield* Runner.migrate({ databaseUrl: Redacted.make(database.url) });
          // It changes nothing the second time.
          yield* Runner.migrate({ databaseUrl: Redacted.make(database.url) });

          expect(yield* roundTrip(runnerUrl, Runner.launchWithoutMigrations)).toEqual([1, 2, 3]);
          const rows = yield* database.psql(`select count(*) from ${TABLE}`);
          expect(Number(rows.stdout.trim())).toBeGreaterThan(0);
        }).pipe(Effect.provide(platform)),
      { timeout: 90_000 },
    );

    it.live(
      "a runner that may not create tables refuses to start on a database nobody migrated",
      () =>
        Effect.gen(function* () {
          const database = yield* postgres;
          yield* createRunnerRole(database);
          const runnerUrl = `postgres://runner:runner@127.0.0.1:${database.port}/cluster`;
          const exit = yield* Runner.launchWithoutMigrations(CountingRunner).pipe(
            Effect.provide(
              Runner.layerSettings({
                databaseUrl: Redacted.make(runnerUrl),
                gatewayToken: Redacted.make(TOKEN),
                gatewayPort: yield* findAvailablePort(),
                port: yield* findAvailablePort(),
                host: "127.0.0.1",
                listenHost: "127.0.0.1",
                shardGroup: "unmanaged",
              }),
            ),
            Effect.timeout("30 seconds"),
            Effect.exit,
          );
          expect(Exit.isFailure(exit)).toBe(true);
          // It names the fix, and creates nothing.
          expect(Cause.pretty((exit as Exit.Failure<unknown, unknown>).cause)).toContain(
            "Runner.migrate",
          );
          const tables = yield* database.psql(`select to_regclass('${TABLE}') is null`);
          expect(tables.stdout.trim()).toBe("t");
        }).pipe(Effect.provide(platform)),
      { timeout: 90_000 },
    );

    it.live("an empty gateway token is refused", () =>
      Effect.gen(function* () {
        const error = yield* Runner.launch(Layer.empty).pipe(
          Effect.provide(
            Runner.layerSettings({
              databaseUrl: Redacted.make("postgres://unused"),
              gatewayToken: Redacted.make(""),
            }),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({ _tag: "Cluster.InvalidSettings" });
      }),
    );

    it.live("launching Layers that host nothing fails instead of idling", () =>
      Effect.gen(function* () {
        const error = yield* Runner.launch(Layer.empty).pipe(
          Effect.provide(
            Runner.layerSettings({
              databaseUrl: Redacted.make("postgres://unused"),
              gatewayToken: Redacted.make(TOKEN),
            }),
          ),
          Effect.flip,
        );
        expect(error).toMatchObject({ _tag: "Cluster.NothingHosted" });
      }),
    );
  },
);
