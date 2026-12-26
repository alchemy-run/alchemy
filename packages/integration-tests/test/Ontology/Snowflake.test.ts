import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologySnowflake from "@alchemy.run/ontology/Snowflake";
import { describe, expect, it } from "@alchemy.run/test";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { account, Balance, Bank, customer, HeldBy } from "./bank.ts";
import { eventCase, storeCases } from "./storeCases.ts";

// Snowflake has no Alchemy profile, so the account to test against is named in the
// environment: SNOWFLAKE_ACCOUNT, SNOWFLAKE_TOKEN (a programmatic access token),
// SNOWFLAKE_WAREHOUSE and SNOWFLAKE_DATABASE. Until one is, this has never run.
describe.skipIf(!process.env.SNOWFLAKE_ACCOUNT)("Ontology in Snowflake", { tags: ["live"] }, () => {
  it.live(
    "answers the store cases as the in-memory store does",
    () =>
      Effect.gen(function* () {
        const engine = OntologySnowflake.Engine({
          account: yield* Config.String("SNOWFLAKE_ACCOUNT"),
          token: yield* Config.Redacted("SNOWFLAKE_TOKEN"),
          warehouse: yield* Config.String("SNOWFLAKE_WAREHOUSE"),
          database: yield* Config.String("SNOWFLAKE_DATABASE"),
          schema: yield* Config.String("SNOWFLAKE_SCHEMA").pipe(Config.withDefault("PUBLIC")),
        }).pipe(Layer.provide(FetchHttpClient.layer));
        const query = (sql: string) =>
          Effect.flatMap(Lake.Engine, (lake) => lake.query(sql)).pipe(Effect.provide(engine));

        const failed: Array<string> = [];
        let n = 0;
        for (const [name, run] of Object.entries(storeCases)) {
          // Each case has its own table, so none reads another's rows.
          const table = `facts_${n++}`;
          yield* query(`DROP TABLE IF EXISTS "${table}"`);
          const exit = yield* Effect.exit(
            run((ontology) => Lake.EngineStore(ontology, { table }).pipe(Layer.provide(engine))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // Snowflake takes a recursive query only at the top of a statement.
        expect(failed).toHaveLength(1);
        expect(failed[0]).toContain(
          "the transitive property DuplicateOf, which Snowflake cannot close",
        );

        yield* query(`DROP TABLE IF EXISTS "facts"`);
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-1"), -20);
        }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(engine))));
        expect(
          yield* query(
            `SELECT a."id", a."balance", a."held_by" FROM "account" a JOIN "overdrawn" o ON o."id" = a."id"`,
          ),
        ).toEqual([{ id: "a-1", balance: -20, held_by: "sam" }]);

        yield* query(`DROP TABLE IF EXISTS "facts"`);
        yield* eventCase("snowflake", query);
      }),
    { timeout: 900_000 },
  );
});
