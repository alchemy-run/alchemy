import * as Azure from "@alchemy.run/azure";
import { withMySqlExecutor } from "@alchemy.run/sql/Migrations";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as mysql from "@distilled.cloud/azure/mysql";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { logLevel, serverRef, tags, testServer, untilGone } from "./server.ts";

const { test } = Test.make({ providers: Azure.providers() });

const program = (collation: string) =>
  Effect.gen(function* () {
    const { group, server } = yield* testServer();
    const database = yield* Azure.MySQL.Database("App", {
      resourceGroup: group.resourceGroupName,
      server: server.serverName,
      charset: "utf8mb4",
      collation,
    });
    return { group, server, database };
  });

const getDatabase = (resourceGroupName: string, serverName: string, databaseName: string) =>
  Effect.gen(function* () {
    const ref = yield* serverRef(resourceGroupName, serverName);
    return yield* mysql.GetDatabase({ ...ref, databaseName });
  });

// One Burstable B1ms server (≈ $0.02/h) for ~10 minutes.
test.provider(
  "create, replace, and delete a database",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, server, database } = yield* stack.deploy(program("utf8mb4_unicode_ci"));
      expect(database.databaseName).toMatch(/^[a-z0-9_]+$/);
      expect(database.server).toEqual(server.serverName);
      const observed = yield* getDatabase(
        group.resourceGroupName,
        server.serverName,
        database.databaseName,
      );
      expect(observed.properties?.charset).toEqual("utf8mb4");
      expect(observed.properties?.collation).toEqual("utf8mb4_unicode_ci");

      // Collation is immutable: changing it replaces the database.
      const replaced = yield* stack.deploy(program("utf8mb4_bin"));
      expect(replaced.database.databaseName).not.toEqual(database.databaseName);
      const reobserved = yield* getDatabase(
        group.resourceGroupName,
        server.serverName,
        replaced.database.databaseName,
      );
      expect(reobserved.properties?.collation).toEqual("utf8mb4_bin");
      expect(
        yield* untilGone(
          getDatabase(group.resourceGroupName, server.serverName, database.databaseName),
        ),
      ).toEqual("gone");

      yield* stack.destroy();
      expect(
        yield* untilGone(
          getDatabase(group.resourceGroupName, server.serverName, replaced.database.databaseName),
        ),
      ).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 900_000 },
);

// Writes `0001_users.sql` into a fresh temp directory; `add` writes later
// migrations into it between deploys.
const migrationsFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-azure-mysql-migrations-" });
  const add = (name: string, sql: string) => fs.writeFileString(path.join(dir, name), sql);
  yield* add("0001_users.sql", "CREATE TABLE users (id INT PRIMARY KEY, name TEXT NOT NULL);");
  return { dir, add };
});

const migrationsProgram = (dir: string) =>
  Effect.gen(function* () {
    const { group, server } = yield* testServer();
    // The deploying machine connects to the public endpoint; the server is
    // deleted at the end of the test.
    const anywhere = yield* Azure.MySQL.FirewallRule("Anywhere", {
      resourceGroup: group.resourceGroupName,
      server: server.serverName,
      startIpAddress: "0.0.0.0",
      endIpAddress: "255.255.255.255",
    });
    const database = yield* Azure.MySQL.Database("App", {
      resourceGroup: group.resourceGroupName,
      // Through the rule, so migrations run once it admits this machine.
      server: anywhere.server,
      migrations: dir,
      migrationsUser: server.administratorLogin.as<string>(),
      migrationsPassword: server.administratorLoginPassword.as<Redacted.Redacted<string>>(),
    });
    return { group, server, database };
  });

/** Applied migration names, read out-of-band over a direct connection. */
const appliedMigrations = (
  host: string,
  database: string,
  user: string,
  password: Redacted.Redacted<string>,
) =>
  withMySqlExecutor(
    {
      host,
      port: 3306,
      database,
      user,
      password: Redacted.value(password),
      ssl: { rejectUnauthorized: true },
    },
    (executor) => executor.query("SELECT name FROM __alchemy_migrations ORDER BY id"),
  ).pipe(Effect.map((rows) => rows.map((row) => row.name)));

// One Burstable B1ms server (≈ $0.02/h) for ~10 minutes.
test.provider(
  "applies pending migrations on deploy",
  (stack) =>
    Effect.gen(function* () {
      const migrations = yield* migrationsFixture;
      const program = migrationsProgram(migrations.dir);
      yield* stack.destroy();

      const { server, database } = yield* stack.deploy(program);
      expect(database.migrationsTable).toEqual("__alchemy_migrations");
      expect(Object.keys(database.migrationsHashes)).toEqual(["0001_users.sql"]);
      const applied = () =>
        appliedMigrations(
          server.fullyQualifiedDomainName,
          database.databaseName,
          server.administratorLogin!,
          server.administratorLoginPassword!,
        );
      expect(yield* applied()).toEqual(["0001_users.sql"]);

      // Nothing changed: the next deploy has nothing to apply.
      const unchanged = yield* stack.plan(program);
      expect(unchanged.resources.App?.action).toEqual("noop");

      yield* migrations.add(
        "0002_posts.sql",
        "CREATE TABLE posts (id INT PRIMARY KEY, title TEXT NOT NULL);",
      );
      const pending = yield* stack.plan(program);
      expect(pending.resources.App?.action).toEqual("update");

      const updated = yield* stack.deploy(program);
      expect(updated.database.databaseName).toEqual(database.databaseName);
      expect(Object.keys(updated.database.migrationsHashes).sort()).toEqual([
        "0001_users.sql",
        "0002_posts.sql",
      ]);
      expect(yield* applied()).toEqual(["0001_users.sql", "0002_posts.sql"]);

      yield* stack.destroy();
      expect(
        yield* untilGone(
          getDatabase(updated.group.resourceGroupName, server.serverName, database.databaseName),
        ),
      ).toEqual("gone");
    }).pipe(Effect.scoped, logLevel),
  { tags, timeout: 1_500_000 },
);
