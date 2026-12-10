import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:share", "live"];

/**
 * The deploying user's own share with this name. `listShares` reports the
 * shares others gave the caller, so owned ones are read through SQL.
 */
const owned = (name: string) =>
  SDK.Mcp.queryRw({
    sql: `select url, source_db_name, access, visibility, "update" from md_information_schema.owned_shares where name = '${name}'`,
  }).pipe(Effect.map(({ rows }) => rows));

/** Who may read the deploying user's share, and what it exposes. */
const grantees = (name: string) =>
  SDK.Mcp.queryRw({
    sql: `select grantee_name, grantee_type, privilege from md_list_share_grantees('${name}') order by all`,
  }).pipe(Effect.map(({ rows }) => rows));

const includePattern = (name: string) =>
  SDK.Mcp.queryRw({
    sql: `select include_pattern from md_information_schema.owned_shares where name = '${name}'`,
  }).pipe(Effect.map(({ rows }) => rows.at(0)?.at(0)));

const databaseExists = (name: string) =>
  SDK.Mcp.listDatabases({ keywords: name, limit: 100 }).pipe(
    Effect.map(({ databases }) => databases.some((database) => database.alias === name)),
  );

test.provider(
  "a share is created, replaced when its options change, and dropped with its stack",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Restricted and hidden: the test database is offered to nobody.
      const program = (props: Partial<MotherDuck.ShareProps> = {}) =>
        Effect.gen(function* () {
          const db = yield* MotherDuck.Database("Db", {});
          const share = yield* MotherDuck.Share("Share", {
            database: db.name,
            access: "restricted",
            visibility: "hidden",
            ...props,
          });
          return { db, share };
        });

      // Create.
      const { db, share } = yield* stack.deploy(program());
      expect(share.url).toMatch(/^md:_share\//);
      expect(share.database).toBe(db.name);
      expect(share.access).toBe("restricted");
      expect(share.visibility).toBe("hidden");
      expect(share.update).toBe("automatic");
      expect(yield* owned(share.name)).toEqual([
        [share.url, db.name, "RESTRICTED", "HIDDEN", "AUTOMATIC"],
      ]);
      // An owned share is not one shared with the caller.
      const { shares } = yield* SDK.Mcp.listShares({});
      expect(JSON.stringify(shares)).not.toContain(share.url);

      // Unchanged props plan no change.
      const plan = yield* stack.plan(program());
      expect(plan.resources.Share?.action).toBe("noop");
      expect(plan.resources.Db?.action).toBe("noop");

      // No statement alters a share, so a changed option replaces it.
      const replaced = (yield* stack.deploy(program({ update: "manual" }))).share;
      expect(replaced.name).not.toBe(share.name);
      expect(replaced.url).not.toBe(share.url);
      expect(replaced.update).toBe("manual");
      expect(yield* owned(replaced.name)).toEqual([
        [replaced.url, db.name, "RESTRICTED", "HIDDEN", "MANUAL"],
      ]);
      expect(yield* owned(share.name)).toEqual([]);

      // The share goes first, then the database it was linked to.
      yield* stack.destroy();
      expect(yield* owned(replaced.name)).toEqual([]);
      expect(yield* databaseExists(db.name)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a share under a chosen name is taken over only with adopt, and made to match",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The test is about a pinned name, so it is derived from the stage.
      const name = `alchemy_test_${(yield* Stage).toLowerCase().replaceAll(/[^a-z0-9_]/g, "_")}_adopt`;

      const program = (allow?: boolean) =>
        Effect.gen(function* () {
          const db = yield* MotherDuck.Database("Db", {});
          const share =
            allow === undefined
              ? undefined
              : yield* MotherDuck.Share("Share", {
                  name,
                  database: db.name,
                  access: "restricted",
                  visibility: "hidden",
                  update: "manual",
                }).pipe(adopt(allow));
          return { db, share };
        });

      // A share made outside the stack, of the stack's own database.
      const { db } = yield* stack.deploy(program());
      yield* SDK.Mcp.queryRw({
        sql: `CREATE SHARE IF NOT EXISTS "${name}" FROM "${db.name}" (ACCESS RESTRICTED, VISIBILITY HIDDEN, UPDATE AUTOMATIC)`,
      });

      const refused = yield* stack.deploy(program(false)).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);

      // Adopted, it is created again with the declared options.
      const { share } = yield* stack.deploy(program(true));
      expect(share?.name).toBe(name);
      expect(share?.update).toBe("manual");
      expect(yield* owned(name)).toEqual([[share?.url, db.name, "RESTRICTED", "HIDDEN", "MANUAL"]]);
      expect((yield* stack.plan(program(false))).resources.Share?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* owned(name)).toEqual([]);
      expect(yield* databaseExists(db.name)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a restricted share's grants and include patterns are synced in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // The only grantee is the deploying user: the share reaches nobody else.
      const me = (yield* SDK.Mcp.getConnectionInfo({})).user.username;

      const program = (props: Partial<MotherDuck.ShareProps> = {}) =>
        Effect.gen(function* () {
          const db = yield* MotherDuck.Database("Db", {});
          const share = yield* MotherDuck.Share("Share", {
            database: db.name,
            access: "restricted",
            visibility: "hidden",
            ...props,
          });
          return { db, share };
        });

      // Grants on a share that is not restricted are refused before any statement.
      const refused = yield* stack
        .deploy(program({ access: "organization", visibility: "discoverable", grants: {} }))
        .pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) {
        expect(refused.failure).toBeInstanceOf(MotherDuck.InvalidShare);
      }

      // Create with one grantee.
      const granted = program({ grants: { users: [me] } });
      const { db, share } = yield* stack.deploy(granted);
      expect(share.grants).toEqual({ users: [me], roles: [] });
      expect(share.include).toBeUndefined();
      expect(yield* grantees(share.name)).toEqual([[me, "user", "read"]]);

      // Unchanged props plan no change.
      expect((yield* stack.plan(granted)).resources.Share?.action).toBe("noop");

      // Reconcile reads the observed grantees: a grant revoked by hand is
      // granted again. Narrowing the share alters it in place.
      yield* SDK.Mcp.queryRw({
        sql: `REVOKE READ ON SHARE "${share.name}" FROM USER "${me}"`,
      });
      expect(yield* grantees(share.name)).toEqual([]);
      const narrowed = (yield* stack.deploy(
        program({ grants: { users: [me] }, include: ["main.*"] }),
      )).share;
      expect(narrowed.name).toBe(share.name);
      expect(narrowed.url).toBe(share.url);
      expect(narrowed.include).toEqual(["main.*"]);
      expect(yield* includePattern(share.name)).toEqual(["main.*"]);
      expect(yield* grantees(share.name)).toEqual([[me, "user", "read"]]);

      // Removing the grant revokes it, and dropping `include` exposes the
      // whole database again, both without replacing the share.
      const revoked = (yield* stack.deploy(program())).share;
      expect(revoked.url).toBe(share.url);
      expect(revoked.grants).toEqual({ users: [], roles: [] });
      expect(revoked.include).toBeUndefined();
      expect(yield* grantees(share.name)).toEqual([]);
      expect(yield* includePattern(share.name)).toBeNull();
      expect((yield* stack.plan(program())).resources.Share?.action).toBe("noop");

      yield* stack.destroy();
      expect(yield* owned(share.name)).toEqual([]);
      expect(yield* databaseExists(db.name)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);
