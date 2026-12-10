import * as Azure from "@alchemy.run/azure";
import { resolveAzureCredentials } from "@alchemy.run/azure/Credentials";
import { withTsqlExecutor } from "@alchemy.run/sql/Migrations";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sql from "@distilled.cloud/azure/sql";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { awaitGone, logLevel, newPassword, SQL_TAGS, sqlServer } from "./harness.ts";

const { test } = Test.make({ providers: Azure.providers() });

// Writes `0001_users.sql` into a fresh temp directory; `add` writes later
// migrations into it between deploys.
const migrationsFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-azure-sql-migrations-" });
  const add = (name: string, text: string) => fs.writeFileString(path.join(dir, name), text);
  yield* add(
    "0001_users.sql",
    "CREATE TABLE users (id INT PRIMARY KEY, name NVARCHAR(100) NOT NULL);",
  );
  return { dir, add };
});

/**
 * A Basic database whose migrations sign in as the deployer: its service
 * principal is the server's Entra administrator. The SQL login stays for the
 * out-of-band check.
 */
const program = (dir: string, password: Redacted.Redacted<string>, clientId: string) =>
  Effect.gen(function* () {
    const { group, server } = yield* sqlServer(password, {
      administrators: {
        login: "alchemy-deployer",
        sid: clientId,
        principalType: "Application",
      },
    });
    // The deploying machine connects to the public endpoint; the server is
    // deleted at the end of the test.
    const anywhere = yield* Azure.Sql.FirewallRule("Anywhere", {
      resourceGroup: group.resourceGroupName,
      server: server.serverName,
      startIpAddress: "0.0.0.0",
      endIpAddress: "255.255.255.255",
    });
    const database = yield* Azure.Sql.Database("App", {
      resourceGroup: group.resourceGroupName,
      // Through the rule, so migrations run once it admits this machine.
      server: anywhere.serverName,
      sku: { name: "Basic" },
      requestedBackupStorageRedundancy: "Local",
      migrations: dir,
    });
    return { group, server, database };
  });

/** Applied migration names, read out-of-band with the SQL login. */
const appliedMigrations = (host: string, database: string, password: Redacted.Redacted<string>) =>
  withTsqlExecutor(
    {
      server: host,
      authentication: {
        type: "default",
        options: { userName: "alchemyadmin", password: Redacted.value(password) },
      },
      options: { database, port: 1433, encrypt: true },
    },
    (executor) => executor.query("SELECT name FROM __alchemy_migrations ORDER BY id"),
  ).pipe(Effect.map((rows) => rows.map((row) => row.name)));

// One Basic database (≈ $0.007/h) and its server for ~10 minutes.
test.provider(
  "applies pending migrations as the deployer's Entra identity",
  (stack) =>
    Effect.gen(function* () {
      const creds = yield* yield* resolveAzureCredentials;
      const password = yield* newPassword;
      const migrations = yield* migrationsFixture;
      const deploy = program(migrations.dir, password, creds.clientId);
      yield* stack.destroy();

      const { group, server, database } = yield* stack.deploy(deploy);
      expect(database.migrationsTable).toEqual("__alchemy_migrations");
      expect(Object.keys(database.migrationsHashes)).toEqual(["0001_users.sql"]);
      const applied = () =>
        appliedMigrations(server.fullyQualifiedDomainName, database.databaseName, password);
      expect(yield* applied()).toEqual(["0001_users.sql"]);

      // Nothing changed: the next deploy has nothing to apply.
      const unchanged = yield* stack.plan(deploy);
      expect(unchanged.resources.App?.action).toEqual("noop");

      yield* migrations.add(
        "0002_posts.sql",
        "CREATE TABLE posts (id INT PRIMARY KEY, title NVARCHAR(200) NOT NULL);",
      );
      const pending = yield* stack.plan(deploy);
      expect(pending.resources.App?.action).toEqual("update");

      const updated = yield* stack.deploy(deploy);
      expect(updated.database.databaseName).toEqual(database.databaseName);
      expect(yield* applied()).toEqual(["0001_users.sql", "0002_posts.sql"]);

      yield* stack.destroy();
      const { subscriptionId } = yield* Azure.AzureEnvironment.current;
      expect(
        yield* awaitGone(
          sql.GetDatabase({
            subscriptionId,
            resourceGroupName: group.resourceGroupName,
            serverName: server.serverName,
            databaseName: database.databaseName,
          }),
        ),
      ).toEqual("gone");
    }).pipe(Effect.scoped, logLevel),
  { tags: SQL_TAGS, timeout: 1_500_000 },
);
