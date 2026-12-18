import * as Planetscale from "@alchemy.run/planetscale";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ps from "@distilled.cloud/planetscale";
import * as Drift from "alchemy/Drift";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Planetscale.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

describe.skipIf(!process.env.PLANETSCALE_TEST)(
  "PostgresBouncer",
  { tags: ["provider:planetscale", "provider:planetscale:postgres", "live"] },
  () => {
    test.provider(
      "create, resize, route a role through it, and delete a dedicated bouncer",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = (props: {
            size?: Planetscale.PostgresBouncerSize;
            parameters?: Record<string, string>;
            routeRole: boolean;
          }) =>
            Effect.gen(function* () {
              const database = yield* Planetscale.PostgresDatabase("Database", {
                clusterSize: "PS_10",
                arch: "arm",
              });
              const bouncer = yield* Planetscale.PostgresBouncer("Pool", {
                database,
                size: props.size,
                parameters: props.parameters,
              });
              const role = yield* Planetscale.PostgresRole("Role", {
                database,
                inheritedRoles: ["postgres"],
                bouncer: props.routeRole ? bouncer : undefined,
              });
              return { database, bouncer, role };
            });

          // Create: a PGB_5 bouncer, role on the local PgBouncer.
          const first = yield* stack.deploy(program({ size: "PGB_5", routeRole: false }));
          const { database, bouncer } = first;
          expect(bouncer).toMatchObject({
            id: expect.any(String),
            name: expect.any(String),
            size: "PGB_5",
            target: "primary",
            replicasPerCell: 1,
            database: database.name,
            branch: "main",
          });
          expect(first.role.bouncer).toBeNull();
          expect(first.role.pooledOrigin.user).toEqual(first.role.username);

          const live = yield* ps.getBouncer({
            organization: database.organization,
            database: database.name,
            branch: "main",
            bouncer: bouncer.name,
          });
          expect(live.id).toEqual(bouncer.id);
          expect(live.sku.name).toEqual("PGB_5");

          // Update: resize + tune a setting in place, and route the role
          // through the bouncer without rotating its credentials.
          const second = yield* stack.deploy(
            program({
              size: "PGB_10",
              parameters: { default_pool_size: "30" },
              routeRole: true,
            }),
          );
          expect(second.bouncer.id).toEqual(bouncer.id);
          expect(second.bouncer.size).toEqual("PGB_10");
          expect(second.bouncer.parameters.default_pool_size).toEqual("30");
          expect(second.role.id).toEqual(first.role.id);
          expect(Redacted.value(second.role.password)).toEqual(Redacted.value(first.role.password));
          expect(second.role.bouncer).toEqual(bouncer.name);
          expect(second.role.pooledOrigin).toMatchObject({
            port: 6432,
            user: `${first.role.username}|${bouncer.name}`,
          });
          expect(Redacted.value(second.role.connectionUrlPooled)).toContain(
            `${encodeURIComponent(`${first.role.username}|${bouncer.name}`)}:`,
          );

          const resized = yield* ps.getBouncer({
            organization: database.organization,
            database: database.name,
            branch: "main",
            bouncer: bouncer.name,
          });
          expect(resized.sku.name).toEqual("PGB_10");
          expect(
            resized.parameters.find(
              (p) => p.namespace === "pgbouncer" && p.name === "default_pool_size",
            )?.value,
          ).toEqual("30");

          // Redeploying the same program plans no changes.
          const plan = yield* stack.plan(
            program({ size: "PGB_10", parameters: { default_pool_size: "30" }, routeRole: true }),
          );
          expect(plan.resources.Pool?.action).toEqual("noop");
          expect(plan.resources.Role?.action).toEqual("noop");

          // Change an undeclared setting outside Alchemy, as the dashboard would.
          const ref = {
            organization: database.organization,
            database: database.name,
            branch: "main",
            bouncer: bouncer.name,
          };
          const setting = (live: ps.PostgresBouncer, name: string) =>
            live.parameters.find((p) => p.namespace === "pgbouncer" && p.name === name);
          yield* ps.updateBouncerResizeRequest({
            ...ref,
            parameters: { pgbouncer: { max_client_conn: "500" } },
          });
          yield* ps.getBouncer(ref).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("5 seconds"),
              until: (live) => setting(live, "max_client_conn")?.value === "500",
              times: 36,
            }),
          );

          // `alchemy drift` sees the change and resets it, keeping the
          // declared setting.
          const target = { name: stack.name, stage: stack.stage };
          const detect = Drift.detect(target).pipe(Effect.provide(stack.state));
          expect((yield* detect).resources.Pool?.action).toEqual("drifted");
          const repaired = yield* Drift.repair(target).pipe(Effect.provide(stack.state));
          expect(repaired.resources.Pool?.action).toEqual("repaired");
          const afterRepair = yield* ps.getBouncer(ref);
          const maxClientConn = setting(afterRepair, "max_client_conn");
          expect(maxClientConn?.value ?? maxClientConn?.default_value).toEqual(
            maxClientConn?.default_value,
          );
          expect(setting(afterRepair, "default_pool_size")?.value).toEqual("30");
          expect((yield* detect).resources.Pool?.action).toEqual("unchanged");

          // Leave out `size` and `parameters`: the bouncer converges to the
          // default size and every setting goes back to its default,
          // including the one changed outside Alchemy.
          const third = yield* stack.deploy(program({ routeRole: true }));
          expect(third.bouncer.id).toEqual(bouncer.id);
          expect(third.bouncer.size).toEqual("PGB_5");
          expect(third.bouncer.parameters).toEqual({});

          const reset = yield* ps.getBouncer(ref);
          expect(reset.sku.name).toEqual("PGB_5");
          for (const name of ["default_pool_size", "max_client_conn"]) {
            const p = setting(reset, name);
            expect(p?.value ?? p?.default_value).toEqual(p?.default_value);
          }

          yield* stack.destroy();

          yield* waitForDatabaseToBeDeleted(database.name, database.organization);
        }).pipe(logLevel),
      { timeout: 1_800_000 },
    );
  },
);

const waitForDatabaseToBeDeleted = Effect.fn(function* (database: string, organization: string) {
  yield* ps.getDatabase({ organization, database }).pipe(
    Effect.flatMap(() => Effect.fail(new DatabaseStillExists())),
    Effect.retry({
      while: (e) => e._tag === "DatabaseStillExists",
      schedule: Schedule.max([Schedule.spaced("5 seconds"), Schedule.recurs(60)]),
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );
});

class DatabaseStillExists extends Data.TaggedError("DatabaseStillExists") {}
