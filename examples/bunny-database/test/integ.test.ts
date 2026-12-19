import { expect } from "bun:test";
import * as Bunny from "@alchemy.run/bunny";
import * as Sql from "@alchemy.run/bunny/Database/Sql";
import * as Test from "@alchemy.run/test/Bun";
import * as database from "@distilled.cloud/bunny/database";
import * as Alchemy from "alchemy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Bunny.providers(),
  state: Alchemy.localState(),
});

// Out-of-band calls to the bunny.net API use the credentials the deploy uses.
const BunnyApi = Layer.mergeAll(Bunny.BunnyAuth, Bunny.fromAuthProvider(), FetchHttpClient.layer);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const outputs = yield* stack;
    yield* destroy(Stack);
    if (outputs === undefined) return;
    const status = yield* database.getDatabaseV3({ db_id: outputs.databaseId }).pipe(
      Effect.as("found"),
      Effect.catchTag("NotFound", () => Effect.succeed("gone")),
      Effect.repeat({
        schedule: Schedule.spaced("2 seconds"),
        until: (status) => status === "gone",
        times: 10,
      }),
      Effect.provide(BunnyApi),
    );
    expect(status).toBe("gone");
  }),
  { timeout: 300_000 },
);

/** Query the database out-of-band with a five-minute read-only token. */
const query = (statement: string) =>
  Effect.gen(function* () {
    const { databaseId, databaseHttpUrl } = yield* stack;
    const now = yield* DateTime.now;
    const { Token } = yield* database.generateDatabaseTokenV3({
      db_id: databaseId,
      Authorization: "read-only",
      ExpiresAt: DateTime.formatIso(now.pipe(DateTime.add({ minutes: 5 }))),
    });
    return yield* Sql.query({ url: databaseHttpUrl, token: Token }, statement);
  }).pipe(Effect.provide(BunnyApi));

test(
  "the deploy applied the migration",
  Effect.gen(function* () {
    expect(yield* query("SELECT name FROM __alchemy_migrations")).toHaveLength(1);
    expect(yield* query("SELECT count(*) AS n FROM notes")).toEqual([{ n: expect.any(Number) }]);
  }),
  { timeout: 60_000 },
);

test(
  "writes a note through the script and reads it back",
  Effect.gen(function* () {
    const { url } = yield* stack;

    // A new `*.bunny.run` hostname takes a few seconds to serve.
    const created = yield* HttpClient.execute(
      HttpClientRequest.post(`${url}/notes`).pipe(HttpClientRequest.bodyText("remember the milk")),
    ).pipe(
      Effect.filterOrFail((response) => response.status === 201),
      Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
    );
    const note = (yield* created.json) as { id: number; body: string };
    expect(note.body).toBe("remember the milk");

    const listed = yield* HttpClient.get(`${url}/notes`);
    expect(listed.status).toBe(200);
    expect(yield* listed.json).toContainEqual(note);

    // The row is in the database.
    expect(yield* query(`SELECT body FROM notes WHERE id = ${note.id}`)).toEqual([
      { body: "remember the milk" },
    ]);
  }),
  { timeout: 120_000 },
);
