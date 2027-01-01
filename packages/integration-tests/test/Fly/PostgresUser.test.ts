import * as Fly from "@alchemy.run/fly";
import { assert, expect, describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as machines from "@distilled.cloud/fly-io/machines";
import { adopt } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { isResourceState, State } from "alchemy/State/State";
import { makeSealingCodec, StateEncryption } from "alchemy/State/StateEncryption";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import { flyApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { waitUntilClusterGone } from "./postgres.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const expectSealedUserRow = Effect.fn(function* (
  stack: Test.ScratchStack,
  fqn: string,
  password: string,
) {
  const { row, attr } = yield* Effect.gen(function* () {
    const stateService = yield* State;
    const state = yield* stateService;
    const found = yield* state.get({ stack: stack.name, stage: stack.stage, fqn });
    assert(isResourceState(found) && found.attr !== undefined);
    return { row: found, attr: found.attr };
  }).pipe(Effect.provide(stack.state));
  expect(Redacted.isRedacted(attr.password)).toBe(true);
  expect(Redacted.isRedacted(attr.connectionUri)).toBe(true);
  expect(Redacted.isRedacted(attr.pooledConnectionUri)).toBe(true);
  const sealed = yield* Effect.gen(function* () {
    const encryption = yield* StateEncryption;
    return yield* makeSealingCodec(encryption).encode(
      { stack: stack.name, stage: stack.stage },
      row,
    );
  }).pipe(Effect.provide(passphraseEncryption({ passphrase: Redacted.make("test") })));
  expect(sealed.includes(password)).toBe(false);
});

describe.concurrent("PostgresUser", () => {
  test.provider(
    "create, seal credentials, update role in place, adopt, guard fly-user, and destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const readerProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const user = yield* Fly.PostgresUser("AppUser", {
            cluster,
            role: "reader",
          });
          return { cluster, user };
        });

        const created = yield* stack.deploy(readerProgram);
        expect(created.user.clusterId).toEqual(created.cluster.clusterId);
        expect(created.user.role).toEqual("reader");
        expect(created.user.database).toEqual("fly-db");
        expect(Redacted.isRedacted(created.user.password)).toBe(true);
        const password = Redacted.value(created.user.password);
        assert(password.length > 0);
        expect(new URL(Redacted.value(created.user.connectionUri)).hostname).toMatch(/^direct\./);
        expect(new URL(Redacted.value(created.user.pooledConnectionUri)).hostname).toMatch(
          /^pgbouncer\./,
        );
        yield* expectSealedUserRow(stack, "AppUser", password);

        yield* expectFound(
          Fly.PostgresUser.lookup({
            clusterId: created.cluster.clusterId,
            username: created.user.username,
          }),
          created.user,
        );

        const noopPlan = yield* stack.plan(readerProgram);
        expect(noopPlan.resources["AppUser"]?.action).toEqual("noop");

        const provider = yield* Provider.findProvider(Fly.PostgresUser);
        const listed = yield* provider.list();
        const foundList = listed.find(
          (row) =>
            row.clusterId === created.cluster.clusterId && row.username === created.user.username,
        );
        expect(foundList).toBeDefined();
        expect(Redacted.value(foundList!.password)).toEqual("");

        // Promote reader -> writer and switch target database in place without replacing the user.
        const writerProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const user = yield* Fly.PostgresUser("AppUser", {
            cluster,
            role: "writer",
            database: "analytics",
          });
          return { cluster, user };
        });
        const updatePlan = yield* stack.plan(writerProgram);
        expect(updatePlan.resources["AppUser"]?.action).toEqual("update");
        const updated = yield* stack.deploy(writerProgram);
        expect(updated.user.username).toEqual(created.user.username);
        expect(updated.user.role).toEqual("writer");
        expect(updated.user.database).toEqual("analytics");
        expect(new URL(Redacted.value(updated.user.connectionUri)).pathname).toEqual("/analytics");
        expect(new URL(Redacted.value(updated.user.pooledConnectionUri)).pathname).toEqual(
          "/analytics",
        );

        yield* expectFound(
          Fly.PostgresUser.lookup({
            clusterId: created.cluster.clusterId,
            username: created.user.username,
            database: "analytics",
          }),
          updated.user,
        );

        const liveUsers = yield* machines.listPostgresUsers({
          postgres_cluster_id: created.cluster.clusterId,
        });
        expect(
          (liveUsers.data ?? []).find((u) => u.username === created.user.username)?.role,
        ).toEqual("writer");

        // Refuses built-in fly-user management.
        const sysErr = yield* stack
          .deploy(
            Effect.gen(function* () {
              const cluster = yield* Fly.Postgres("Cluster", {
                region: "iad",
                plan: "dev-256",
                pgMajorVersion: 18,
              });
              const user = yield* Fly.PostgresUser("AppUser", {
                cluster,
                role: "writer",
                database: "analytics",
              });
              const sysUser = yield* Fly.PostgresUser("SysUser", {
                cluster,
                username: "fly-user",
                role: "reader",
              });
              return { cluster, user, sysUser };
            }),
          )
          .pipe(Effect.flip);
        expect(sysErr._tag).toEqual("Fly.PostgresSystemUserError");

        // Out-of-band named user is refused until adopted, and role converges on adopt.
        const manualUser = "adopted_user";
        yield* machines.createPostgresUser({
          postgres_cluster_id: created.cluster.clusterId,
          username: manualUser,
          role: "reader",
        });
        const adoptProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const user = yield* Fly.PostgresUser("AppUser", {
            cluster,
            role: "writer",
            database: "analytics",
          });
          const adopted = yield* Fly.PostgresUser("AdoptedUser", {
            cluster,
            username: manualUser,
            role: "writer",
          });
          return { cluster, user, adopted };
        });
        const unownedErr = yield* stack.deploy(adoptProgram).pipe(Effect.flip);
        expect(unownedErr._tag).toEqual("OwnedBySomeoneElse");
        const adopted = yield* stack.deploy(adoptProgram).pipe(adopt(true));
        expect(adopted.adopted.username).toEqual(manualUser);
        expect(adopted.adopted.role).toEqual("writer");

        // Renaming a managed user replaces it and deletes the old user.
        const renamedUser = "renamed_user";
        const renameProgram = Effect.gen(function* () {
          const cluster = yield* Fly.Postgres("Cluster", {
            region: "iad",
            plan: "dev-256",
            pgMajorVersion: 18,
          });
          const user = yield* Fly.PostgresUser("AppUser", {
            cluster,
            role: "writer",
            database: "analytics",
          });
          const adoptedUser = yield* Fly.PostgresUser("AdoptedUser", {
            cluster,
            username: renamedUser,
            role: "writer",
          });
          return { cluster, user, adoptedUser };
        });
        const renamePlan = yield* stack.plan(renameProgram);
        expect(renamePlan.resources["AdoptedUser"]?.action).toEqual("replace");
        const renamed = yield* stack.deploy(renameProgram);
        expect(renamed.adoptedUser.username).toEqual(renamedUser);
        const afterRename = yield* machines.listPostgresUsers({
          postgres_cluster_id: created.cluster.clusterId,
        });
        const afterRenameNames = (afterRename.data ?? []).map((u) => u.username);
        expect(afterRenameNames).toContain(renamedUser);
        expect(afterRenameNames).not.toContain(manualUser);

        // Remove users while cluster stays alive and verify out-of-band delete.
        yield* stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* Fly.Postgres("Cluster", {
              region: "iad",
              plan: "dev-256",
              pgMajorVersion: 18,
            });
            return { cluster };
          }),
        );
        const afterDrop = yield* machines.listPostgresUsers({
          postgres_cluster_id: created.cluster.clusterId,
        });
        const remaining = (afterDrop.data ?? []).map((u) => u.username);
        expect(remaining).not.toContain(created.user.username);
        expect(remaining).not.toContain(renamedUser);
        expect(remaining).toContain("fly-user");

        yield* stack.destroy();
        expect(yield* waitUntilClusterGone(created.cluster.clusterId)).toEqual("gone");
      }).pipe(logLevel),
    { tags: ["provider:fly", "provider:fly:postgres", "live"], timeout: 180_000 },
  );
});
