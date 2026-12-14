import { expect } from "bun:test";
import * as MotherDuck from "@alchemy.run/motherduck";
import * as Test from "@alchemy.run/test/Bun";
import * as SDK from "@distilled.cloud/motherduck";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";
import { ordersDive } from "../src/dive.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: MotherDuck.providers(),
  state: Alchemy.localState(),
  profile: process.env.ALCHEMY_PROFILE,
});

// Out-of-band SDK calls sign in the way the deploy does: `MOTHERDUCK_TOKEN`
// when it is set, otherwise the selected profile.
const MotherDuckHttp = Layer.mergeAll(
  MotherDuck.MotherDuckAuth,
  MotherDuck.fromAuthProvider(),
  FetchHttpClient.layer,
);

const stack = beforeAll(deploy(Stack), { timeout: 120_000 });

/**
 * Alchemy never deletes a service account, so the test deletes the one its
 * deploy created. Deleting an account deletes its data: this refuses any
 * username that is not this example's.
 */
const removeReader = (username: string) =>
  username.startsWith("alchemy_example_dives_")
    ? SDK.deleteUser({ username }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        Effect.provide(MotherDuckHttp),
      )
    : Effect.die(new Error(`refusing to delete MotherDuck user ${username}`));

afterAll.skipIf(!!process.env.NO_DESTROY)(
  Effect.gen(function* () {
    const out = yield* stack;
    yield* destroy(Stack).pipe(Effect.ensuring(Effect.ignore(removeReader(out.reader))));

    // The Dive opted into deletion, and the database is dropped with the stack.
    const dive = yield* Mcp.readDive({ id: out.diveId, content_limit: 1 }).pipe(
      Effect.as("found"),
      Effect.catchTag("DiveNotFound", () => Effect.succeed("gone")),
      Effect.provide(MotherDuckHttp),
    );
    expect(dive).toBe("gone");
    const { databases } = yield* Mcp.listDatabases({ keywords: out.database, limit: 100 }).pipe(
      Effect.provide(MotherDuckHttp),
    );
    expect(databases?.some((database) => database.alias === out.database)).toBe(false);

    // The service account outlived the destroy until `removeReader` deleted it.
    const users = yield* SDK.listUsers.items({ limit: 100 }).pipe(
      Stream.filter((user) => user.username === out.reader),
      Stream.runCollect,
      Effect.provide(MotherDuckHttp),
    );
    expect(Array.from(users)).toEqual([]);
  }),
  { timeout: 120_000 },
);

test(
  "creates the service account and a read-scaling token for it",
  Effect.gen(function* () {
    const out = yield* stack;
    const users = yield* SDK.listUsers.items({ limit: 100 }).pipe(
      Stream.filter((user) => user.username === out.reader),
      Stream.runCollect,
    );
    expect(Array.from(users).map((user) => user.is_service_account)).toEqual([true]);

    const { tokens } = yield* SDK.listTokens({ username: out.reader });
    expect(tokens.find((token) => token.name === out.tokenName)?.token_type).toBe("read_scaling");
  }).pipe(Effect.provide(MotherDuckHttp)),
  { timeout: 60_000 },
);

test(
  "applies the migration and shares the database with the service account",
  Effect.gen(function* () {
    const out = yield* stack;
    const orders = yield* Mcp.query({
      database: out.database,
      sql: "select count(*)::int as orders from orders",
    });
    expect(orders.rows).toEqual([[3]]);
    const applied = yield* Mcp.query({
      database: out.database,
      sql: "select name from __alchemy_migrations order by name",
    });
    expect(applied.rows).toEqual([["0001_orders.sql"]]);

    const grantees = yield* Mcp.queryRw({
      sql: `select grantee_name from md_list_share_grantees('${out.share}')`,
    });
    expect(grantees.rows).toEqual([[out.reader]]);
  }).pipe(Effect.provide(MotherDuckHttp)),
  { timeout: 60_000 },
);

test(
  "publishes a Dive that queries the database",
  Effect.gen(function* () {
    const out = yield* stack;
    const { dive } = yield* Mcp.readDive({ id: out.diveId });
    expect(dive?.title).toStartWith("Orders by day");
    expect(dive?.content).toBe(ordersDive(out.database));
    expect(dive?.current_version).toBe(1);
  }).pipe(Effect.provide(MotherDuckHttp)),
  { timeout: 60_000 },
);
