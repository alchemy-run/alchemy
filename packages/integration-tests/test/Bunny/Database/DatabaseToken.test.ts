import * as Bunny from "@alchemy.run/bunny";
import * as Sql from "@alchemy.run/bunny/Database/Sql";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as database from "@distilled.cloud/bunny/database";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:database", "live"];

const HOUR = 60 * 60 * 1000;

const app = (props: Omit<Bunny.Database.DatabaseTokenProps, "database"> = {}) =>
  Effect.gen(function* () {
    const db = yield* Bunny.Database.Database("Db", {});
    const token = yield* Bunny.Database.DatabaseToken("Token", {
      database: db.databaseId,
      ...props,
    });
    return {
      databaseId: db.databaseId,
      httpUrl: db.httpUrl,
      token: token.token,
      authorization: token.authorization,
      expiresAt: token.expiresAt,
      tokenDatabase: token.database,
    };
  });

/** Run SQL with the deployed token itself: the proof it is live. */
const sql = (deployed: { httpUrl: string; token: Redacted.Redacted<string> }, statement: string) =>
  Sql.query({ url: deployed.httpUrl, token: deployed.token }, statement);

test.provider(
  "mint once, keep on redeploy, mint again when a prop changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Full access and no expiry by default.
      const created = yield* stack.deploy(app());
      expect(created.authorization).toEqual("full-access");
      expect(created.expiresAt).toBeUndefined();
      expect(created.tokenDatabase).toEqual(created.databaseId);
      yield* sql(created, "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
      yield* sql(created, "INSERT INTO items (name) VALUES ('first')");
      expect(yield* sql(created, "SELECT name FROM items")).toEqual([{ name: "first" }]);

      // An unchanged redeploy plans nothing and hands out the same token.
      const plan = yield* stack.plan(app());
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);
      const kept = yield* stack.deploy(app());
      expect(Redacted.value(kept.token)).toEqual(Redacted.value(created.token));

      // A new access level mints a new token in place; the database refuses
      // its writes with its own error.
      const readOnly = yield* stack.deploy(app({ authorization: "read-only" }));
      expect(readOnly.databaseId).toEqual(created.databaseId);
      expect(readOnly.authorization).toEqual("read-only");
      expect(Redacted.value(readOnly.token)).not.toEqual(Redacted.value(created.token));
      expect(yield* sql(readOnly, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);
      const refused = yield* Effect.result(
        sql(readOnly, "INSERT INTO items (name) VALUES ('refused')"),
      );
      expect(Result.isFailure(refused) && refused.failure.message).toContain("Write permission");
      expect(yield* sql(readOnly, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);

      // bunny.net can't revoke one token: the replaced one still works.
      expect(yield* sql(created, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);

      // An expiration mints again, with the expiry bunny.net was given.
      const now = yield* Clock.currentTimeMillis;
      const expiring = yield* stack.deploy(
        app({ authorization: "read-only", expiration: "2 hours" }),
      );
      expect(Redacted.value(expiring.token)).not.toEqual(Redacted.value(readOnly.token));
      expect(expiring.expiresAt).toBeGreaterThan(now + HOUR);
      expect(expiring.expiresAt).toBeLessThan(now + 3 * HOUR);
      expect(yield* sql(expiring, "SELECT count(*) AS n FROM items")).toEqual([{ n: 1 }]);

      // Within an hour of its expiry, a token is minted again on deploy.
      const short = yield* stack.deploy(
        app({ authorization: "read-only", expiration: "30 minutes" }),
      );
      // A token is a signed JWT whose claims are in whole seconds: two mints
      // in the same second are the same string.
      yield* Effect.sleep("1100 millis");
      const renewed = yield* stack.deploy(
        app({ authorization: "read-only", expiration: "30 minutes" }),
      );
      expect(Redacted.value(renewed.token)).not.toEqual(Redacted.value(short.token));

      // Deleting the database ends every token.
      yield* stack.destroy();
      const status = yield* database.getDatabaseV3({ db_id: created.databaseId }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (status) => status === "gone",
          times: 10,
        }),
      );
      expect(status).toEqual("gone");
      const afterDelete = yield* Effect.result(sql(created, "SELECT 1"));
      expect(Result.isFailure(afterDelete)).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "an expiration that is not a duration fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const failed = yield* Effect.result(stack.deploy(app({ expiration: "next tuesday" })));
      expect(Result.isFailure(failed) && String(failed.failure)).toContain(
        "DatabaseTokenInvalidExpiration",
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
