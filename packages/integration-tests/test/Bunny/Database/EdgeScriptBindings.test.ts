import * as Bunny from "@alchemy.run/bunny";
import * as Sql from "@alchemy.run/bunny/Database/Sql";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as database from "@distilled.cloud/bunny/database";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import DatabaseEdgeScript, { Db } from "./fixtures/edge-script.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BunnyDatabaseEdgeScriptStack",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const script = yield* DatabaseEdgeScript;
    const db = yield* Db;
    return {
      url: script.url.as<string>(),
      scriptId: script.scriptId,
      databaseId: db.databaseId,
      httpUrl: db.httpUrl,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

type Body = { ok: boolean; result?: any; error?: string };

// No retry: the deploy returns once the edge serves the script, and a script
// that failed to start answers an empty 500, which is not JSON.
const call = (route: string, params: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const query = new URLSearchParams(params).toString();
    const response = yield* HttpClient.get(`${url}${route}?${query}`);
    expect(response.status).toBe(200);
    return (yield* response.json) as Body;
  });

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

describe(
  "Bunny Database bindings on an Edge Script",
  {
    tags: ["provider:bunny", "provider:bunny:database", "provider:bunny:scripting", "live"],
    sequential: true,
  },
  () => {
    // `test.provider` supplies the bunny.net credentials for the out-of-band reads.
    test.provider(
      "SQL.LibSQL inserts into the migrated table",
      (_stack) =>
        Effect.gen(function* () {
          const inserted = yield* call("/sql", { body: "from-sql" });
          expect(inserted).toEqual({ ok: true, result: { count: expect.any(Number) } });
          expect(inserted.result.count).toBeGreaterThanOrEqual(1);
          expect(
            yield* outOfBand("SELECT count(*) AS n FROM notes WHERE body = 'from-sql'"),
          ).toEqual([{ n: inserted.result.count }]);
        }),
      { timeout: 120_000 },
    );

    test(
      "Drizzle.LibSQL inserts and selects",
      Effect.gen(function* () {
        const body = yield* call("/drizzle", { body: "from-drizzle" });
        expect(body.error).toBeUndefined();
        expect(body.result.bodies).toContain("from-drizzle");
      }),
      { timeout: 120_000 },
    );

    test.provider(
      "the bundle holds the web build of @libsql/client and stubs refused built-ins",
      (_stack) =>
        Effect.gen(function* () {
          const { scriptId } = yield* stack;
          const release = yield* scripting.getActiveEdgeScriptRelease({ id: scriptId });
          const imports = [...(release.Code ?? "").matchAll(/^import .*?["']([^"']+)["'];?$/gm)]
            .map((match) => match[1])
            .sort();
          // Every import left is one the runtime loads.
          expect(imports.filter((specifier) => !specifier.startsWith("node:"))).toEqual([]);
          expect(imports).not.toContain("node:child_process");
          expect(release.Code).not.toContain("libsql/sqlite3");

          // The stub loads, and fails only when called.
          const refused = yield* call("/refused");
          expect(refused.ok).toBe(false);
          expect(refused.error).toContain(
            "node:child_process.execSync is not available on bunny.net Edge Scripting",
          );
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "destroy deletes the script and the database",
      (_stack) =>
        Effect.gen(function* () {
          const { databaseId, scriptId } = yield* stack;
          yield* destroy(Stack);
          const gone = <E, R>(read: Effect.Effect<boolean, E, R>) =>
            read.pipe(
              Effect.repeat({
                schedule: Schedule.spaced("1 second"),
                until: (isGone) => isGone,
                times: 10,
              }),
            );
          expect(
            yield* gone(
              database.getDatabaseV3({ db_id: databaseId }).pipe(
                Effect.as(false),
                Effect.catchTag("NotFound", () => Effect.succeed(true)),
              ),
            ),
          ).toBe(true);
          expect(
            yield* gone(
              scripting.getEdgeScript({ id: scriptId }).pipe(
                Effect.map((script) => script.Deleted === true),
                Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed(true)),
              ),
            ),
          ).toBe(true);
        }),
      { timeout: 300_000 },
    );
  },
);
