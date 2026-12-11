import * as Planetscale from "@alchemy.run/planetscale";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ps from "@distilled.cloud/planetscale";
import * as Drift from "alchemy/Drift";
import * as Plan from "alchemy/Plan";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { InMemoryService, inMemoryState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { expectFound } from "../lookup.ts";

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const TEST_STACK = "planetscale-postgres-parameters";
const TEST_STAGE = "test";
const INSTANCE_ID = "852f6ec2e19b66589825efe14dca2971";

const freshState = Layer.effect(
  State,
  Effect.sync(() => InMemoryService({})),
);

const { test: planTest } = Test.make({
  providers: Planetscale.providers(),
  state: freshState,
});

const { test: liveTest } = Test.make({
  providers: Planetscale.providers(),
});

const seed = (resources: Record<string, ResourceState>) =>
  Effect.gen(function* () {
    const state = yield* yield* State;
    for (const [fqn, value] of Object.entries(resources)) {
      yield* state.set({ stack: TEST_STACK, stage: TEST_STAGE, fqn, value });
    }
  });

const makePlan = <A, Err = never, Req = never>(
  effect: Effect.Effect<A, Err, Req>,
  options?: Plan.MakePlanOptions,
): Effect.Effect<Plan.Plan<A>, Err, State> =>
  // @ts-expect-error - Stack.make's typing erases R unsoundly here
  Effect.gen(function* () {
    // @ts-expect-error
    return yield* effect.pipe(
      // @ts-expect-error
      Stack.make({
        name: TEST_STACK,
        providers: Layer.empty,
        state: inMemoryState(),
      }),
      Effect.provideService(Stage, TEST_STAGE),
      Effect.flatMap((stackSpec: any) => Plan.make(stackSpec, options)),
      Effect.provide(Planetscale.providers()),
    );
  });

const stateRow = (
  fqn: string,
  resourceType: string,
  props: Record<string, unknown>,
  attr: Record<string, unknown>,
): ResourceState => ({
  instanceId: INSTANCE_ID,
  providerVersion: 0,
  logicalId: fqn,
  fqn,
  namespace: undefined,
  resourceType,
  status: "created",
  props,
  attr,
  bindings: [],
  downstream: [],
});

const databaseAttrs = (parameters?: Record<string, Record<string, string>>) => ({
  id: "db_123",
  name: "app-db",
  organization: "test-org",
  state: "ready",
  defaultBranch: "main",
  plan: "scaler",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  htmlUrl: "https://app.planetscale.com/test-org/app-db",
  region: { slug: "us-east" },
  migrationsDir: undefined,
  migrationsTable: undefined,
  migrationsHashes: {},
  importHashes: {},
  clusterSize: "PS_10_AWS_X86",
  arch: "x86" as const,
  requireApprovalForDeploy: false,
  restrictBranchRegion: false,
  productionBranchWebConsole: false,
  deletionProtection: false,
  ...(parameters !== undefined ? { parameters } : {}),
});

const branchAttrs = (parameters?: Record<string, Record<string, string>>) => ({
  name: "staging",
  organization: "test-org",
  database: "app-db",
  parentBranch: "main",
  production: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  htmlUrl: "https://app.planetscale.com/test-org/app-db/staging",
  region: { slug: "us-east" },
  migrationsDir: undefined,
  migrationsTable: undefined,
  migrationsHashes: {},
  importHashes: {},
  desiredReplicas: undefined,
  hasReplicas: false,
  hasReadOnlyReplicas: false,
  ...(parameters !== undefined ? { parameters } : {}),
});

const roleAttrs = () => ({
  id: "role_123",
  name: "app-role",
  expiresAt: null,
  host: "gateway.psdb.cloud",
  username: "app-role",
  password: Redacted.make("secret"),
  database: "app-db",
  databaseName: "postgres",
  origin: {
    scheme: "postgres",
    host: "gateway.psdb.cloud",
    port: 5432,
    database: "postgres",
    user: "app-role",
    password: Redacted.make("secret"),
  },
  pooledOrigin: {
    scheme: "postgres",
    host: "gateway.psdb.cloud",
    port: 6432,
    database: "postgres",
    user: "app-role",
    password: Redacted.make("secret"),
  },
  connectionUrl: Redacted.make("postgresql://..."),
  connectionUrlPooled: Redacted.make("postgresql://..."),
  inheritedRoles: ["pg_read_all_data"],
  successor: "postgres",
  organization: "test-org",
  branch: "staging",
  ttl: null,
});

describe("PostgresParameters helpers", { tags: ["unit", "provider:planetscale", "local"] }, () => {
  it("observedParameters falls back to default_value when value is null", () => {
    const observed = Planetscale.observedParameters(
      [
        { namespace: "pgconf", name: "max_connections", value: null, default_value: "100" },
        { namespace: "pgconf", name: "work_mem", value: "16MB", default_value: "4MB" },
        { namespace: "pgconf", name: "shared_preload_libraries", value: null, default_value: null },
        { namespace: "pgconf", name: "search_path", value: "", default_value: '"$user", public' },
      ],
      {
        pgconf: {
          max_connections: "100",
          work_mem: "16MB",
          shared_preload_libraries: "",
          search_path: "",
        },
      },
    );

    expect(observed).toEqual({
      pgconf: {
        max_connections: "100",
        search_path: "",
        shared_preload_libraries: "",
        work_mem: "16MB",
      },
    });
  });

  it("observedParameters keeps only declared parameters", () => {
    const list: ReadonlyArray<Planetscale.ObservedPostgresParameter> = [
      { namespace: "pgconf", name: "work_mem", value: "8MB", default_value: "4MB" },
      { namespace: "pgconf", name: "max_connections", value: "200", default_value: "100" },
      { namespace: "patroni", name: "loop_wait", value: null, default_value: "10" },
      { namespace: "pgbouncer", name: "default_pool_size", value: "50", default_value: "20" },
      // Same name as a declared pgconf parameter, but another namespace.
      { namespace: "pgbouncer", name: "work_mem", value: "1", default_value: "1" },
    ];

    expect(
      Planetscale.observedParameters(list, {
        pgconf: { work_mem: "16MB" },
        pgbouncer: { default_pool_size: "50" },
      }),
    ).toEqual({
      pgbouncer: { default_pool_size: "50" },
      pgconf: { work_mem: "8MB" },
    });
    expect(Planetscale.observedParameters(list, {})).toEqual({});
  });

  it("diffParameters returns undefined when declared values match defaults with value: null", () => {
    const desired = {
      pgconf: {
        max_connections: "100",
        shared_preload_libraries: "",
      },
    };
    const observed = Planetscale.observedParameters(
      [
        {
          namespace: "pgconf",
          name: "max_connections",
          value: null,
          default_value: "100",
          restart: true,
        },
        {
          namespace: "pgconf",
          name: "shared_preload_libraries",
          value: null,
          default_value: null,
          restart: true,
        },
      ],
      desired,
    );

    expect(Planetscale.diffParameters(observed, desired)).toBeUndefined();
  });

  it("diffParameters returns undefined for undefined or empty desired parameters", () => {
    const observed = { pgconf: { work_mem: "4MB" } };

    expect(Planetscale.diffParameters(observed, undefined)).toBeUndefined();
    expect(Planetscale.diffParameters(observed, {})).toBeUndefined();
    expect(Planetscale.diffParameters(observed, { pgconf: {} })).toBeUndefined();
  });

  it("diffParameters sends only changed entries within a namespace and across namespaces", () => {
    const desired = {
      pgconf: {
        max_connections: "100", // matches default_value -> omitted
        work_mem: "16MB", // changed -> included
      },
      pgbouncer: {
        default_pool_size: "50", // changed -> included
        max_client_conn: "500", // not yet in observed -> included
      },
      patroni: {
        loop_wait: "10", // unchanged -> entire namespace omitted
      },
    };
    const observed = Planetscale.observedParameters(
      [
        { namespace: "pgconf", name: "max_connections", value: null, default_value: "100" },
        { namespace: "pgconf", name: "work_mem", value: "4MB", default_value: "4MB" },
        { namespace: "pgconf", name: "statement_timeout", value: "30s", default_value: "0" },
        { namespace: "pgbouncer", name: "default_pool_size", value: "20", default_value: "20" },
        { namespace: "patroni", name: "loop_wait", value: null, default_value: "10" },
      ],
      desired,
    );

    const delta = Planetscale.diffParameters(observed, desired);

    expect(delta).toEqual({
      pgbouncer: {
        default_pool_size: "50",
        max_client_conn: "500",
      },
      pgconf: {
        work_mem: "16MB",
      },
    });
  });

  it("diffParameters is upsert-only and ignores keys omitted from desired", () => {
    const observed = {
      pgconf: {
        max_connections: "200",
        work_mem: "16MB",
      },
    };

    expect(
      Planetscale.diffParameters(observed, {
        pgconf: { max_connections: "200" },
      }),
    ).toBeUndefined();
  });

  it("parametersRequireRestart detects restart flags only for parameters in delta", () => {
    const list: ReadonlyArray<Planetscale.ObservedPostgresParameter> = [
      {
        namespace: "pgconf",
        name: "max_connections",
        value: "100",
        default_value: "100",
        restart: true,
      },
      {
        namespace: "pgconf",
        name: "work_mem",
        value: "4MB",
        default_value: "4MB",
        restart: false,
      },
      {
        namespace: "pgbouncer",
        name: "work_mem",
        value: "1",
        default_value: "1",
        restart: true,
      },
    ];

    expect(
      Planetscale.parametersRequireRestart(list, {
        pgconf: { work_mem: "16MB" },
      }),
    ).toBe(false);

    expect(
      Planetscale.parametersRequireRestart(list, {
        pgconf: { max_connections: "200", work_mem: "16MB" },
      }),
    ).toBe(true);
  });
});

describe(
  "PostgresParameters plan-time diff",
  { tags: ["unit", "provider:planetscale", "local"] },
  () => {
    planTest(
      "changing parameters on PostgresDatabase updates in place and keeps downstream name stable",
      Effect.gen(function* () {
        const dbAttrs = databaseAttrs({ pgconf: { work_mem: "4MB" } });

        yield* seed({
          Db: stateRow(
            "Db",
            "Planetscale.PostgresDatabase",
            {
              name: "app-db",
              clusterSize: "PS_10",
              parameters: { pgconf: { work_mem: "4MB" } },
            },
            dbAttrs,
          ),
          Branch: stateRow(
            "Branch",
            "Planetscale.PostgresBranch",
            { name: "staging", database: dbAttrs },
            branchAttrs({ pgconf: { work_mem: "4MB" } }),
          ),
          Role: stateRow(
            "Role",
            "Planetscale.PostgresRole",
            {
              name: "app-role",
              database: dbAttrs,
              branch: branchAttrs({ pgconf: { work_mem: "4MB" } }),
              inheritedRoles: ["pg_read_all_data"],
            },
            roleAttrs(),
          ),
        });

        const plan = yield* Effect.gen(function* () {
          const db = yield* Planetscale.PostgresDatabase("Db", {
            name: "app-db",
            clusterSize: "PS_10",
            parameters: { pgconf: { work_mem: "16MB" } },
          });
          const branch = yield* Planetscale.PostgresBranch("Branch", {
            name: "staging",
            database: db,
          });
          yield* Planetscale.PostgresRole("Role", {
            name: "app-role",
            database: db,
            branch,
            inheritedRoles: ["pg_read_all_data"],
          });
        }).pipe(makePlan);

        expect(plan.resources.Db!.action).toBe("update");
        expect(plan.resources.Branch!.action).toBe("update");
        expect(plan.resources.Role!.action).toBe("update");
      }),
    );

    planTest(
      "changing parameters on PostgresBranch updates in place and keeps downstream role from replacing",
      Effect.gen(function* () {
        const dbAttrs = databaseAttrs({ pgconf: { work_mem: "4MB" } });
        const bAttrs = branchAttrs({ pgconf: { work_mem: "4MB" } });

        yield* seed({
          Branch: stateRow(
            "Branch",
            "Planetscale.PostgresBranch",
            {
              name: "staging",
              database: dbAttrs,
              parameters: { pgconf: { work_mem: "4MB" } },
            },
            bAttrs,
          ),
          Role: stateRow(
            "Role",
            "Planetscale.PostgresRole",
            {
              name: "app-role",
              database: dbAttrs,
              branch: bAttrs,
              inheritedRoles: ["pg_read_all_data"],
            },
            roleAttrs(),
          ),
        });

        const plan = yield* Effect.gen(function* () {
          const branch = yield* Planetscale.PostgresBranch("Branch", {
            name: "staging",
            database: dbAttrs as unknown as Planetscale.PostgresDatabase,
            parameters: { pgconf: { work_mem: "16MB" } },
          });
          yield* Planetscale.PostgresRole("Role", {
            name: "app-role",
            database: dbAttrs as unknown as Planetscale.PostgresDatabase,
            branch,
            inheritedRoles: ["pg_read_all_data"],
          });
        }).pipe(makePlan);

        expect(plan.resources.Branch!.action).toBe("update");
        expect(plan.resources.Role!.action).toBe("update");
      }),
    );

    planTest(
      "drifted output.parameters triggers in-place update even when declared props are unchanged",
      Effect.gen(function* () {
        const dbAttrs = databaseAttrs({ pgconf: { work_mem: "4MB" } });
        const bAttrs = branchAttrs({ pgconf: { work_mem: "4MB" } });

        yield* seed({
          Db: stateRow(
            "Db",
            "Planetscale.PostgresDatabase",
            {
              name: "app-db",
              clusterSize: "PS_10",
              parameters: { pgconf: { work_mem: "16MB" } },
            },
            dbAttrs,
          ),
          // Names its database directly, so only its own drift can update it.
          Branch: stateRow(
            "Branch",
            "Planetscale.PostgresBranch",
            {
              name: "staging",
              database: "app-db",
              parameters: { pgconf: { work_mem: "16MB" } },
            },
            bAttrs,
          ),
        });

        const plan = yield* Effect.gen(function* () {
          yield* Planetscale.PostgresDatabase("Db", {
            name: "app-db",
            clusterSize: "PS_10",
            parameters: { pgconf: { work_mem: "16MB" } },
          });
          yield* Planetscale.PostgresBranch("Branch", {
            name: "staging",
            database: "app-db",
            parameters: { pgconf: { work_mem: "16MB" } },
          });
        }).pipe(makePlan);

        expect(plan.resources.Db!.action).toBe("update");
        expect(plan.resources.Branch!.action).toBe("update");
      }),
    );

    planTest(
      "unchanged parameters and legacy state rows without parameters plan noop",
      Effect.gen(function* () {
        const dbAttrs = databaseAttrs({ pgconf: { work_mem: "16MB" } });
        const legacyBranchAttrs = branchAttrs();

        yield* seed({
          Db: stateRow(
            "Db",
            "Planetscale.PostgresDatabase",
            {
              name: "app-db",
              clusterSize: "PS_10",
              parameters: { pgconf: { work_mem: "16MB" } },
            },
            dbAttrs,
          ),
          Branch: stateRow(
            "Branch",
            "Planetscale.PostgresBranch",
            { name: "staging", database: dbAttrs },
            legacyBranchAttrs,
          ),
        });

        const plan = yield* Effect.gen(function* () {
          const db = yield* Planetscale.PostgresDatabase("Db", {
            name: "app-db",
            clusterSize: "PS_10",
            parameters: { pgconf: { work_mem: "16MB" } },
          });
          yield* Planetscale.PostgresBranch("Branch", {
            name: "staging",
            database: db,
          });
        }).pipe(makePlan);

        expect(plan.resources.Db!.action).toBe("noop");
        expect(plan.resources.Branch!.action).toBe("noop");
      }),
    );
  },
);

describe.skipIf(!process.env.PLANETSCALE_TEST)(
  "PostgresParameters (live)",
  { tags: ["provider:planetscale", "provider:planetscale:postgres", "live"] },
  () => {
    liveTest.provider(
      "PostgresDatabase and PostgresBranch configure and update cluster parameters in place",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (dbWorkMem: string, branchWorkMem: string) =>
            Effect.gen(function* () {
              const database = yield* Planetscale.PostgresDatabase("ParamsDatabase", {
                clusterSize: "PS_10",
                parameters: {
                  pgconf: { work_mem: dbWorkMem },
                },
              });
              const branch = yield* Planetscale.PostgresBranch("ParamsBranch", {
                database,
                parentBranch: "main",
                parameters: {
                  pgconf: { work_mem: branchWorkMem },
                },
              });

              return { database, branch };
            });

          const first = yield* stack.deploy(program("8MB", "8MB"));

          expect(first.database.parameters).toEqual({ pgconf: { work_mem: "8MB" } });
          expect(first.branch.parameters).toEqual({ pgconf: { work_mem: "8MB" } });

          const liveDbParams = yield* ps.listParameters({
            organization: first.database.organization,
            database: first.database.name,
            branch: "main",
            internal: false,
          });
          expect(
            liveDbParams.find((p) => p.namespace === "pgconf" && p.name === "work_mem")?.value,
          ).toEqual("8MB");

          const liveBranchParams = yield* ps.listParameters({
            organization: first.branch.organization,
            database: first.branch.database,
            branch: first.branch.name,
            internal: false,
          });
          expect(
            liveBranchParams.find((p) => p.namespace === "pgconf" && p.name === "work_mem")?.value,
          ).toEqual("8MB");

          yield* expectFound(
            Planetscale.PostgresDatabase.lookup({ name: first.database.name }),
            first.database,
            {
              ignore: [
                "migrationsDir",
                "migrationsTable",
                "migrationsHashes",
                "importHashes",
                "parameters",
              ],
            },
          );
          yield* expectFound(
            Planetscale.PostgresBranch.lookup({
              database: first.branch.database,
              name: first.branch.name,
            }),
            first.branch,
            {
              ignore: [
                "migrationsDir",
                "migrationsTable",
                "migrationsHashes",
                "importHashes",
                "desiredReplicas",
                "parameters",
              ],
            },
          );

          const noopPlan = yield* stack.plan(program("8MB", "8MB"));
          expect(noopPlan.resources.ParamsDatabase).toMatchObject({ action: "noop" });
          expect(noopPlan.resources.ParamsBranch).toMatchObject({ action: "noop" });

          const second = yield* stack.deploy(program("16MB", "12MB"));
          expect(second.database.id).toEqual(first.database.id);
          expect(second.database.parameters).toEqual({ pgconf: { work_mem: "16MB" } });
          expect(second.branch.name).toEqual(first.branch.name);
          expect(second.branch.parameters).toEqual({ pgconf: { work_mem: "12MB" } });

          const updatedDbParams = yield* ps.listParameters({
            organization: second.database.organization,
            database: second.database.name,
            branch: "main",
            internal: false,
          });
          expect(
            updatedDbParams.find((p) => p.namespace === "pgconf" && p.name === "work_mem")?.value,
          ).toEqual("16MB");

          const updatedBranchParams = yield* ps.listParameters({
            organization: second.branch.organization,
            database: second.branch.database,
            branch: second.branch.name,
            internal: false,
          });
          expect(
            updatedBranchParams.find((p) => p.namespace === "pgconf" && p.name === "work_mem")
              ?.value,
          ).toEqual("12MB");

          const { plan: driftPlan } = yield* Drift.plan({
            name: stack.name,
            stage: stack.stage,
          }).pipe(Effect.provide(stack.state));
          expect(driftPlan.resources.ParamsDatabase).toMatchObject({
            action: "noop",
            drift: undefined,
          });
          expect(driftPlan.resources.ParamsBranch).toMatchObject({
            action: "noop",
            drift: undefined,
          });

          yield* stack.destroy();
          yield* waitForDatabaseToBeDeleted(first.database.name, first.database.organization);
        }).pipe(logLevel),
      { timeout: 5_000_000 },
    );
  },
);

const waitForDatabaseToBeDeleted = Effect.fn(function* (database: string, organization: string) {
  yield* ps.getDatabase({ organization, database }).pipe(
    Effect.flatMap(() => Effect.fail(new DatabaseStillExists())),
    Effect.retry({
      while: (e): e is DatabaseStillExists => e instanceof DatabaseStillExists,
      schedule: Schedule.spaced("2 seconds"),
      times: 45,
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );
});

class DatabaseStillExists extends Data.TaggedError("DatabaseStillExists") {}
