import * as Surrealdb from "@alchemy.run/surrealdb";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { asOwner, asUser, expectClusterGone, options } from "./support.ts";

const { test } = Test.make(options);

const tags = ["provider:surrealdb", "provider:surrealdb:user", "live"];

const Cluster = Surrealdb.Cluster("Cluster", { region: "cloudflare-eu" });

const Db = Effect.gen(function* () {
  return yield* Surrealdb.Database("Db", {
    cluster: yield* Cluster,
    namespace: "app",
    migrations: `${import.meta.dirname}/fixtures/migrations`,
  });
});

const scopeOf = ({ cluster, namespace, name }: Surrealdb.DatabaseRef) => ({
  cluster,
  namespace,
  database: name,
});

/** The database's users and their roles, read as the owner. */
const usersOf = (db: Surrealdb.DatabaseRef) =>
  asOwner<[{ users: Array<{ name: string; roles: Array<string> }> }]>(
    scopeOf(db),
    "INFO FOR DB STRUCTURE;",
  ).pipe(Effect.map(([{ users }]) => users.map(({ name, roles }) => ({ name, roles }))));

const canSignIn = (user: Surrealdb.UserAttributes) =>
  asUser(user, "RETURN 1").pipe(
    Effect.as(true),
    Effect.catchTag("ClientFailed", () => Effect.succeed(false)),
  );

test.provider(
  "each role signs in and can do what it allows",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { db, viewer, editor, owner } = yield* stack.deploy(
        Effect.gen(function* () {
          const db = yield* Db;
          return {
            db,
            viewer: yield* Surrealdb.User("Viewer", { database: db, roles: ["VIEWER"] }),
            editor: yield* Surrealdb.User("Editor", { database: db, roles: ["EDITOR"] }),
            owner: yield* Surrealdb.User("Owner", { database: db, roles: ["OWNER"] }),
          };
        }),
      );
      const read = "SELECT VALUE body FROM note ORDER BY body";

      yield* asUser(editor, "CREATE note SET body = 'editor'");
      yield* asUser(owner, "CREATE note SET body = 'owner'");
      // SurrealDB answers a viewer's write with success and writes nothing.
      const [written] = yield* asUser<[unknown[]]>(viewer, "CREATE note SET body = 'viewer'");
      expect(written).toEqual([]);
      for (const user of [viewer, editor, owner]) {
        for (const url of [user.httpEndpoint, user.endpoint]) {
          const [bodies] = yield* asUser<[string[]]>(user, read, url);
          expect(bodies).toEqual(["editor", "owner"]);
        }
      }

      const define = "DEFINE USER other ON DATABASE PASSWORD 'other' ROLES VIEWER";
      const refused = yield* asUser(editor, define).pipe(Effect.flip);
      expect(refused.message).toContain("Not enough permissions");
      yield* asUser(owner, define);
      expect((yield* usersOf(db)).map(({ name }) => name)).toContain("other");

      yield* stack.destroy();
      yield* expectClusterGone(db.cluster);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "roles and passwords change in place, and the password only when asked",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = (props: Omit<Surrealdb.UserProps, "database">) =>
        Effect.gen(function* () {
          const db = yield* Db;
          return { db, user: yield* Surrealdb.User("App", { database: db, ...props }) };
        });
      const reveal = (user: Surrealdb.UserAttributes) => Redacted.value(user.password);

      const { db, user: created } = yield* stack.deploy(app({ roles: ["VIEWER"] }));
      expect(Redacted.isRedacted(created.password)).toBe(true);
      expect(reveal(created)).toHaveLength(64);
      const unchanged = yield* stack.plan(app({ roles: ["VIEWER"] }));
      expect(unchanged.resources.App?.action).toBe("noop");

      const { user: promoted } = yield* stack.deploy(app({ roles: ["EDITOR"] }));
      expect(promoted.name).toBe(created.name);
      expect(reveal(promoted)).toBe(reveal(created));
      expect(yield* usersOf(db)).toEqual([{ name: created.name, roles: ["EDITOR"] }]);
      const [written] = yield* asUser<[unknown[]]>(promoted, "CREATE note SET body = 'x'");
      expect(written).toHaveLength(1);

      // A password with quotes, a backslash and SurrealQL in it stays a password.
      const password = Redacted.make(`it's "quoted" \\ '; REMOVE TABLE note; --`);
      const { user: rotated } = yield* stack.deploy(app({ roles: ["EDITOR"], password }));
      expect(reveal(rotated)).toBe(Redacted.value(password));
      expect(yield* canSignIn(rotated)).toBe(true);
      expect(yield* canSignIn(promoted)).toBe(false);

      // Removing the prop keeps the password.
      const { user: kept } = yield* stack.deploy(app({ roles: ["EDITOR"] }));
      expect(reveal(kept)).toBe(reveal(rotated));
      expect(yield* canSignIn(kept)).toBe(true);

      // A password changed elsewhere is set again by the next update.
      yield* asOwner(scopeOf(db), `ALTER USER ${created.name} ON DATABASE PASSWORD 'elsewhere'`);
      expect(yield* canSignIn(kept)).toBe(false);
      const { user: repaired } = yield* stack.deploy(app({ roles: ["OWNER"] }));
      expect(reveal(repaired)).toBe(reveal(kept));
      expect(yield* canSignIn(repaired)).toBe(true);

      // A user removed elsewhere is defined again, with the same password.
      yield* asOwner(scopeOf(db), `REMOVE USER ${created.name} ON DATABASE`);
      const { user: recreated } = yield* stack.deploy(app({ roles: ["VIEWER"] }));
      expect(reveal(recreated)).toBe(reveal(kept));
      expect(yield* canSignIn(recreated)).toBe(true);

      yield* stack.destroy();
      yield* expectClusterGone(db.cluster);
      yield* stack.destroy();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a new name or database replaces the user, and removing it deletes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const app = (user?: { name: string; on: "Db" | "Other" }) =>
        Effect.gen(function* () {
          const db = yield* Db;
          const other = yield* Surrealdb.Database("Other", {
            cluster: yield* Cluster,
            namespace: "app",
          });
          const app = user
            ? yield* Surrealdb.User("App", {
                database: user.on === "Db" ? db : other,
                name: user.name,
                roles: ["EDITOR"],
              })
            : undefined;
          return { db, other, user: app };
        });

      const first = yield* stack.deploy(app({ name: "first", on: "Db" }));
      const renamed = yield* stack.deploy(app({ name: "second", on: "Db" }));
      expect((yield* usersOf(first.db)).map(({ name }) => name)).toEqual(["second"]);
      expect(Redacted.value(renamed.user!.password)).not.toBe(Redacted.value(first.user!.password));

      const moved = yield* stack.deploy(app({ name: "second", on: "Other" }));
      expect(moved.user!.database).toBe(first.other.name);
      expect(yield* usersOf(first.db)).toEqual([]);
      expect(yield* canSignIn(moved.user!)).toBe(true);

      yield* stack.deploy(app());
      expect(yield* usersOf(first.other)).toEqual([]);

      yield* stack.destroy();
      yield* expectClusterGone(first.db.cluster);
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a user created elsewhere is refused unless adopted, which sets its password",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const db = yield* stack.deploy(Db);
      yield* asOwner(
        scopeOf(db),
        "DEFINE USER existing ON DATABASE PASSWORD 'theirs' ROLES VIEWER DURATION FOR TOKEN 2h",
      );
      const app = (allow: boolean) =>
        Effect.gen(function* () {
          return yield* Surrealdb.User("App", {
            database: yield* Db,
            name: "existing",
            roles: ["EDITOR"],
          }).pipe(adopt(allow));
        });

      const refused = yield* stack.deploy(app(false)).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(OwnedBySomeoneElse);

      const adopted = yield* stack.deploy(app(true));
      expect(yield* canSignIn(adopted)).toBe(true);
      expect(yield* canSignIn({ ...adopted, password: Redacted.make("theirs") })).toBe(false);
      // What Alchemy does not manage is kept.
      const [info] = yield* asOwner<[string]>(scopeOf(db), "INFO FOR USER existing ON DATABASE");
      expect(info).toContain("ROLES EDITOR DURATION FOR TOKEN 2h");

      yield* stack.destroy();
      yield* expectClusterGone(db.cluster);
    }),
  { tags, timeout: 180_000 },
);
