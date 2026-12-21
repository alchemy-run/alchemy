import { Docker, dockerLive } from "@alchemy.run/docker";
import * as Domain from "@alchemy.run/domain";
import * as DomainCluster from "@alchemy.run/domain/EffectCluster";
import * as Cluster from "@alchemy.run/effect-cluster";
import { TABLE } from "@alchemy.run/effect-cluster/ObjectHost";
import * as Runner from "@alchemy.run/effect-cluster/Runner";
import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { findAvailablePort } from "../Docker/Runtime.ts";

class Incremented extends Domain.Event("Incremented", { by: Schema.Int }) {}

class Increment extends Domain.Command("Increment", {
  input: { id: Schema.String, by: Schema.Int },
  events: [Incremented],
}) {}

class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  commands: [Increment],
  keyOf: (command) => command.id,
  decide: { Increment: (_, command) => [new Incremented({ by: command.by })] },
  evolve: { Incremented: (state, event) => ({ total: state.total + event.by }) },
}) {}

/** What every counter added up to, in one key. */
class GrandTotal extends Domain.View("GrandTotal", {
  from: [Counter],
  key: Schema.String,
  keyOf: { Incremented: () => "all" },
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: { Incremented: (view, event) => ({ total: view.total + event.by }) },
}) {}

/** GrandTotal at version 1, which also counts the increments. */
class GrandTotalV1 extends Domain.View("GrandTotal", {
  from: [Counter],
  key: Schema.String,
  keyOf: { Incremented: () => "all" },
  state: Schema.Struct({ total: Schema.Int, increments: Schema.Int }),
  initial: { total: 0, increments: 0 },
  evolve: {
    Incremented: (view, event) => ({
      total: view.total + event.by,
      increments: view.increments + 1,
    }),
  },
  version: 1,
}) {}

class CountingV1 extends Domain.Model("Counting", { aggregates: [Counter] }) {}

/** The update that adds GrandTotal. */
class CountingV2 extends Domain.Model("Counting", {
  aggregates: [Counter],
  views: [GrandTotal],
}) {}

/** The update that bumps the version of GrandTotal. */
class CountingV3 extends Domain.Model("Counting", {
  aggregates: [Counter],
  views: [GrandTotalV1],
}) {}

const V1 = CountingV1.layer(Layer.empty).pipe(Layer.provide(DomainCluster.layerEntities()));
const V2 = CountingV2.layer(Layer.empty).pipe(Layer.provide(DomainCluster.layerEntities()));
const V3 = CountingV3.layer(Layer.empty).pipe(Layer.provide(DomainCluster.layerEntities()));

const TOKEN = Redacted.make("unmanaged-test-token");

/** What a test reads and writes in the database it was given. */
interface Database {
  /** The owner's URL: it may create tables. */
  readonly url: string;
  readonly psql: (sql: string) => ReturnType<Docker["Service"]["run"]>;
  /** Creates a role that may read and write the tables of `public` but has no DDL rights: it can create no table. */
  readonly createRoleWithoutDdl: Effect.Effect<
    { readonly role: string; readonly url: string },
    unknown
  >;
  readonly tableCount: Effect.Effect<number, unknown>;
  readonly storedRows: Effect.Effect<number, unknown>;
}

/** A Postgres container for the whole file, handing out a new database on each call. */
class Postgres extends Context.Service<
  Postgres,
  { readonly database: Effect.Effect<Database, unknown> }
>()("test/Postgres") {
  /** A new database, with a name of its own. */
  static readonly create = Effect.flatMap(Postgres, (postgres) => postgres.database);

  static readonly layer = Layer.effect(
    Postgres,
    Effect.gen(function* () {
      const docker = yield* Docker;
      const port = yield* findAvailablePort();
      const container = `alchemy-test-unmanaged-pg-${port}`;
      yield* Effect.addFinalizer(() => docker.run(["rm", "-f", container]).pipe(Effect.ignore));
      yield* docker.run([
        "run",
        "-d",
        "--name",
        container,
        "-p",
        `127.0.0.1:${port}:5432`,
        "-e",
        "POSTGRES_PASSWORD=test",
        "postgres:17-alpine",
      ]);
      const psqlIn = (database: string) => (sql: string) =>
        docker.run([
          "exec",
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          database,
          "-tA",
          "-c",
          sql,
        ]);
      // Postgres restarts once after its first start: it takes connections over TCP only once it is up.
      yield* psqlIn("postgres")("select 1").pipe(
        Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
      );

      const created = yield* Ref.make(0);

      return {
        database: Effect.gen(function* () {
          const name = `db_${yield* Ref.getAndUpdate(created, (n) => n + 1)}`;
          const psql = psqlIn(name);
          yield* psqlIn("postgres")(`create database ${name}`);
          const count = (sql: string) =>
            psql(sql).pipe(Effect.map((out) => Number(out.stdout.trim())));
          return {
            url: `postgres://postgres:test@127.0.0.1:${port}/${name}`,
            psql,
            createRoleWithoutDdl: Effect.gen(function* () {
              const role = `${name}_without_ddl`;
              yield* psql(
                [
                  `create role ${role} login password 'runner'`,
                  `grant connect on database ${name} to ${role}`,
                  `grant usage on schema public to ${role}`,
                  `alter default privileges in schema public grant select, insert, update, delete on tables to ${role}`,
                  `alter default privileges in schema public grant usage, select on sequences to ${role}`,
                ].join("; "),
              );
              return { role, url: `postgres://${role}:runner@127.0.0.1:${port}/${name}` };
            }),
            tableCount: count(
              "select count(*) from information_schema.tables where table_schema = 'public'",
            ),
            storedRows: count(`select count(*) from ${TABLE}`),
          } satisfies Database;
        }),
      };
    }),
  );
}

/** The gateway of a runner that is running, in the scope of the test that started it. */
class RunnerGateway extends Context.Service<RunnerGateway, { readonly url: string }>()(
  "test/RunnerGateway",
) {}

/** Starts a runner hosting `hosted` on `databaseUrl` and waits until its gateway answers. */
const runnerOn = (
  hosted: Layer.Layer<never, never, any>,
  databaseUrl: string,
  launch: typeof Runner.launch = Runner.launch,
) =>
  Layer.effect(
    RunnerGateway,
    Effect.gen(function* () {
      const gatewayPort = yield* findAvailablePort();
      const runnerPort = yield* findAvailablePort();
      const running = yield* launch(hosted).pipe(
        Effect.provide(
          Runner.layerSettings({
            databaseUrl: Redacted.make(databaseUrl),
            gatewayToken: TOKEN,
            gatewayPort,
            port: runnerPort,
            host: "127.0.0.1",
            listenHost: "127.0.0.1",
            shardGroup: "unmanaged",
          }),
        ),
        Effect.forkScoped,
      );
      const url = `http://127.0.0.1:${gatewayPort}`;
      const http = yield* HttpClient.HttpClient;
      const healthy = http
        .get(`${url}/health`)
        .pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }));
      yield* Effect.raceFirst(healthy, Fiber.join(running));
      return { url };
    }),
  );

/**
 * A runtime of its own for each build, as every redeployed process has, so a later version of a
 * model can be built in this process after an earlier one.
 */
const aRuntime = (name: string) =>
  Layer.sync(RuntimeContext, () => createHostRuntimeContext("Test.Host")(name));

/** `model` as a caller that is not a runner hosts it: no database, only the gateway's URL and token. */
const throughGateway = (model: Layer.Layer<never, never, any>, name: string) =>
  model.pipe(
    Layer.provide(Cluster.layerClient(name)),
    Layer.provide(aRuntime(`${name} client`)),
    Layer.provide(
      Layer.unwrap(
        Effect.map(RunnerGateway, ({ url }) => Cluster.Gateway.layer({ url, token: TOKEN })),
      ),
    ),
  );

/** A runner hosting `model` on `databaseUrl`, and `model` as a client that reaches it through its gateway. */
const deployed = (
  model: Layer.Layer<never, never, any>,
  databaseUrl: string,
  launch: typeof Runner.launch = Runner.launch,
) =>
  throughGateway(model, "Counting").pipe(
    Layer.provideMerge(
      runnerOn(
        model.pipe(
          Layer.provide(Cluster.layerRunner("Counting")),
          Layer.provide(aRuntime("Counting runner")),
        ),
        databaseUrl,
        launch,
      ),
    ),
  );

const platform = Layer.mergeAll(
  Layer.provideMerge(dockerLive(), NodeServices.layer),
  FetchHttpClient.layer,
);

const describe = layer(Layer.provideMerge(Postgres.layer, platform), {
  excludeTestServices: true,
});

const tags = [
  "local",
  "provider:cluster",
  "provider:cluster:unmanaged",
  "provider:docker",
] as const;

describe("Effect Cluster runners deployed outside Alchemy", (it) => {
  it.effect(
    "Runner.launch creates the tables it needs",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;
        expect(yield* db.tableCount).toBe(0);

        yield* Effect.gen(function* () {
          yield* (yield* Counter).send(new Increment({ id: "a", by: 1 }));

          expect(yield* db.tableCount).toBeGreaterThan(0);
        }).pipe(Effect.provide(deployed(V1, db.url)));
      }),
    { timeout: 90_000, tags },
  );

  it.effect(
    "Runner.migrate creates the tables, so a runner that may not create tables can host the model",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;
        const withoutDdl = yield* db.createRoleWithoutDdl;
        const denied = yield* db
          .psql(`set role ${withoutDdl.role}; create table nope (id int)`)
          .pipe(Effect.flip);
        expect(JSON.stringify(denied)).toContain("permission denied");

        yield* Runner.migrate({ databaseUrl: Redacted.make(db.url) });
        yield* Runner.migrate({ databaseUrl: Redacted.make(db.url) });
        expect(yield* db.tableCount).toBeGreaterThan(0);

        yield* Effect.gen(function* () {
          const sent = yield* (yield* Counter).send(new Increment({ id: "a", by: 1 }));

          expect(sent.version).toBe(1);
        }).pipe(Effect.provide(deployed(V1, withoutDdl.url, Runner.launchWithoutMigrations)));
      }),
    { timeout: 90_000, tags },
  );

  it.effect(
    "a runner that may not create tables refuses an unmigrated database, naming Runner.migrate, and creates nothing",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;
        const withoutDdl = yield* db.createRoleWithoutDdl;

        const exit = yield* Runner.launchWithoutMigrations(
          V1.pipe(Layer.provide(Cluster.layerRunner("Counting"))),
        ).pipe(
          Effect.provide(
            Runner.layerSettings({
              databaseUrl: Redacted.make(withoutDdl.url),
              gatewayToken: TOKEN,
              gatewayPort: yield* findAvailablePort(),
              port: yield* findAvailablePort(),
            }),
          ),
          Effect.timeout("30 seconds"),
          Effect.exit,
        );

        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("Runner.migrate");
        expect(yield* db.tableCount).toBe(0);
      }),
    { timeout: 90_000, tags },
  );

  it.effect(
    "commands sent through the gateway reach the aggregate: each one gets the next version",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;

        yield* Effect.gen(function* () {
          const counter = yield* Counter;
          const first = yield* counter.send(new Increment({ id: "visits", by: 1 }));
          const second = yield* counter.send(new Increment({ id: "visits", by: 1 }));
          const third = yield* counter.send(new Increment({ id: "visits", by: 1 }));

          expect([first.version, second.version, third.version]).toEqual([1, 2, 3]);
        }).pipe(Effect.provide(deployed(V1, db.url)));
      }),
    { timeout: 90_000, tags },
  );

  it.effect(
    "a view added by an update is backfilled from the events written before it existed",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;
        yield* Effect.gen(function* () {
          const counter = yield* Counter;
          yield* counter.send(new Increment({ id: "a", by: 5 }));
          yield* counter.send(new Increment({ id: "b", by: 7 }));
        }).pipe(Effect.provide(deployed(V1, db.url)));

        const total = yield* Effect.gen(function* () {
          const grand = yield* GrandTotal;
          return yield* grand.get("all").pipe(
            Effect.map(Option.match({ onNone: () => 0, onSome: (view) => view.total })),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (total) => total === 12,
              times: 30,
            }),
          );
        }).pipe(Effect.provide(deployed(V2, db.url)));

        expect(total).toBe(12);
      }),
    { timeout: 120_000, tags },
  );

  it.effect(
    "bumping the version of a view replays the events it was built from",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;
        yield* Effect.gen(function* () {
          const counter = yield* Counter;
          yield* counter.send(new Increment({ id: "a", by: 5 }));
          yield* counter.send(new Increment({ id: "b", by: 7 }));
        }).pipe(Effect.provide(deployed(V2, db.url)));

        const replayed = yield* Effect.gen(function* () {
          const grand = yield* GrandTotalV1;
          return yield* grand.get("all").pipe(
            Effect.map(Option.getOrUndefined),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (view) => view?.total === 12,
              times: 30,
            }),
          );
        }).pipe(Effect.provide(deployed(V3, db.url)));

        expect(replayed).toEqual({ total: 12, increments: 2 });
      }),
    { timeout: 120_000, tags },
  );

  it.effect(
    "the gateway answers /health to anyone and refuses every other call without its token",
    () =>
      Effect.gen(function* () {
        const db = yield* Postgres.create;

        yield* Effect.gen(function* () {
          const { url } = yield* RunnerGateway;
          const http = yield* HttpClient.HttpClient;

          const health = yield* http.get(`${url}/health`);
          const noToken = yield* http.get(`${url}/rpc`);
          const wrongToken = yield* http.get(`${url}/rpc`, {
            headers: { authorization: "Bearer not-the-token" },
          });

          expect(health.status).toBe(200);
          expect(noToken.status).toBe(401);
          expect(wrongToken.status).toBe(401);
        }).pipe(Effect.provide(deployed(V1, db.url)));
      }),
    { timeout: 90_000, tags },
  );

  it.effect(
    "an empty gateway token is refused",
    () =>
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
    { tags },
  );

  it.effect(
    "launching Layers that host nothing fails with Cluster.NothingHosted instead of idling",
    () =>
      Effect.gen(function* () {
        const error = yield* Runner.launch(Layer.empty).pipe(
          Effect.provide(
            Runner.layerSettings({
              databaseUrl: Redacted.make("postgres://unused"),
              gatewayToken: TOKEN,
            }),
          ),
          Effect.flip,
        );

        expect(error).toMatchObject({ _tag: "Cluster.NothingHosted" });
      }),
    { tags },
  );
});
