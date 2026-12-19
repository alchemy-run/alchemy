import * as Bunny from "@alchemy.run/bunny";
import * as Sql from "@alchemy.run/bunny/Database/Sql";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as database from "@distilled.cloud/bunny/database";
import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import DatabaseBindingsWorker, { Db } from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyDatabaseBindingsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* DatabaseBindingsWorker;
    const db = yield* Db;
    return {
      url: worker.url.as<string>(),
      databaseId: db.databaseId,
      libsqlUrl: db.url,
      httpUrl: db.httpUrl,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; tag?: string; error?: string };

// A fresh workers.dev URL takes a few seconds to serve: retry until the
// route answers JSON. A typed refusal (`ok: false`) is an answer too.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    return yield* HttpClient.get(`${url}${route}?${query}`).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((response) => response.json),
      Effect.map((body) => body as Body),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
  });

const expectOk = (body: Body) =>
  expect({ ok: body.ok, tag: body.tag, error: body.error }).toEqual({ ok: true });

/** Query the database out-of-band with a five-minute read-only token. */
const outOfBand = (statement: string) =>
  Effect.gen(function* () {
    const { databaseId, httpUrl } = yield* stack;
    const now = yield* DateTime.now;
    const { Token } = yield* database.generateDatabaseTokenV3({
      db_id: databaseId,
      Authorization: "read-only",
      ExpiresAt: DateTime.formatIso(now.pipe(DateTime.add({ minutes: 5 }))),
    });
    return yield* Sql.query({ url: httpUrl, token: Token }, statement);
  });

/** The last day, as the usage and statistics reads take it. */
const lastDay = Effect.gen(function* () {
  const now = yield* DateTime.now;
  return {
    from: DateTime.formatIso(now.pipe(DateTime.subtract({ days: 1 }))),
    to: DateTime.formatIso(now),
  };
});

describe(
  "Bunny Database bindings on a Cloudflare Worker",
  {
    tags: ["provider:bunny", "provider:bunny:database", "provider:cloudflare", "live"],
    sequential: true,
  },
  () => {
    describe("Connect", () => {
      // `test.provider` supplies the bunny.net credentials for the out-of-band reads.
      test.provider(
        "SQL.LibSQL inserts into the migrated table",
        (_stack) =>
          Effect.gen(function* () {
            const { libsqlUrl } = yield* stack;
            const inserted = yield* call("/connect/insert", { body: "from-sql" });
            expectOk(inserted);
            expect(inserted.result.count).toBeGreaterThanOrEqual(1);

            const tokens = yield* call("/connect/tokens");
            expectOk(tokens);
            expect(tokens.result.url).toBe(libsqlUrl);

            const rows = yield* outOfBand(
              "SELECT count(*) AS n FROM notes WHERE body = 'from-sql'",
            );
            expect(rows).toEqual([{ n: inserted.result.count }]);
            expect(yield* outOfBand("SELECT count(*) AS n FROM __alchemy_migrations")).toEqual([
              { n: 1 },
            ]);
          }),
        { timeout: 120_000 },
      );

      test(
        "Drizzle.LibSQL inserts and selects",
        Effect.gen(function* () {
          const body = yield* call("/connect/drizzle", { body: "from-drizzle" });
          expectOk(body);
          expect(body.result.bodies).toContain("from-drizzle");
        }),
        { timeout: 120_000 },
      );

      test(
        "the accessors work with @libsql/client directly",
        Effect.gen(function* () {
          const body = yield* call("/connect/client");
          expectOk(body);
          expect(body.result.count).toBeGreaterThanOrEqual(1);
        }),
        { timeout: 120_000 },
      );

      test.provider(
        "a read-only connection reads, and the database refuses its write",
        (_stack) =>
          Effect.gen(function* () {
            const read = yield* call("/readonly/select");
            expectOk(read);
            expect(read.result.count).toBeGreaterThanOrEqual(1);

            const write = yield* call("/readonly/insert");
            expect(write.ok).toBe(false);
            expect(write.tag).toBe("ClientError");
            // `@libsql/client` reports the database's 403 and drops its body
            // ("Current session doesn't not have Write permission ...").
            expect(write.error).toContain("HTTP status 403");
            expect(
              yield* outOfBand("SELECT count(*) AS n FROM notes WHERE body = 'read-only-write'"),
            ).toEqual([{ n: 0 }]);
          }),
        { timeout: 120_000 },
      );

      test(
        "an unchanged redeploy binds the same tokens",
        Effect.gen(function* () {
          const before = yield* call("/connect/tokens");
          expectOk(before);
          expect(before.result.fullAccess).toMatch(/^[0-9a-f]{64}$/);
          expect(before.result.readOnly).not.toBe(before.result.fullAccess);

          yield* deploy(Stack);

          const after = yield* call("/connect/tokens");
          expectOk(after);
          expect(after.result).toEqual(before.result);
          expectOk(yield* call("/connect/insert", { body: "after-redeploy" }));
        }),
        { timeout: 300_000 },
      );
    });

    describe("GetUsage", () => {
      test(
        "reads the bound database's usage",
        Effect.gen(function* () {
          const range = yield* lastDay;
          const body = yield* call("/usage", range);
          expectOk(body);
          expect(Object.keys(body.result).sort()).toEqual([
            "AvgLatencyMs",
            "RowsRead",
            "RowsWritten",
          ]);

          // A day that ended before the database existed has no usage.
          const now = yield* DateTime.now;
          const before = yield* call("/usage", {
            from: DateTime.formatIso(now.pipe(DateTime.subtract({ days: 3 }))),
            to: DateTime.formatIso(now.pipe(DateTime.subtract({ days: 2 }))),
          });
          expectOk(before);
          expect(before.result).toEqual({ RowsRead: 0, RowsWritten: 0, AvgLatencyMs: 0 });
        }),
        { timeout: 120_000 },
      );

      test(
        "the host's scoped key cannot read the database's settings",
        Effect.gen(function* () {
          const body = yield* call("/account/database");
          expect(body.ok).toBe(false);
          expect(body.tag).toBe("Forbidden");
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetStatistics", () => {
      test(
        "reads the bound database's hourly charts",
        Effect.gen(function* () {
          const range = yield* lastDay;
          const body = yield* call("/statistics", range);
          expectOk(body);
          expect(body.result.charts).toEqual([
            "DelegatedWriteRequests",
            "Latency",
            "QueryCount",
            "RowReadCount",
            "RowWriteCount",
            "Storage",
          ]);
          expect(body.result.queryCount.length).toBeGreaterThanOrEqual(24);
          expect(body.result.queryCount[0]).toHaveLength(2);
        }),
        { timeout: 120_000 },
      );
    });

    describe("destroy", () => {
      test.provider(
        "deletes the database, which ends its tokens",
        (_stack) =>
          Effect.gen(function* () {
            const { databaseId } = yield* stack;
            yield* destroy(Stack);
            const status = yield* database.getDatabaseV3({ db_id: databaseId }).pipe(
              Effect.as("found" as const),
              Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                until: (status) => status === "gone",
                times: 10,
              }),
            );
            expect(status).toBe("gone");
          }),
        { timeout: 300_000 },
      );
    });
  },
);
