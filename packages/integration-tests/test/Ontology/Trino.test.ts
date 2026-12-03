import * as Docker from "@alchemy.run/docker";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologyTrino from "@alchemy.run/ontology/Trino";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy } from "./bank.ts";
import { eventCase, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

describe("Ontology in a lake read by Trino", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "answers the store cases as the in-memory store does, in the SQL Athena speaks",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("Trino", {
            image: "trinodb/trino:476",
            ports: [{ external: 0, internal: 8080 }],
            start: true,
          }),
        );
        const engine = OntologyTrino.Engine({
          url: `http://127.0.0.1:${db.ports["8080/tcp"]!}`,
          user: "test",
          catalog: "memory",
          schema: "default",
        }).pipe(Layer.provide(FetchHttpClient.layer));
        const trino = {
          Engine: engine,
          query: (sql: string) =>
            Effect.flatMap(Lake.Engine, (lake) => lake.query(sql)).pipe(Effect.provide(engine)),
        };
        // The server answers before a node is there to scan and write a table.
        yield* trino
          .query(`CREATE TABLE IF NOT EXISTS "ready" ("ok" BIGINT)`)
          .pipe(
            Effect.andThen(trino.query(`INSERT INTO "ready" SELECT COUNT(*) FROM "ready"`)),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 90 }),
          );

        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          // Each case starts with no facts: its ontology's views, over an empty table.
          yield* trino.query(`DROP TABLE IF EXISTS "facts"`);
          const exit = yield* Effect.exit(
            run((ontology) => Lake.EngineStore(ontology).pipe(Layer.provide(trino.Engine))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // Trino has no recursion to a fixpoint: a transitive property is refused by name.
        expect(failed).toHaveLength(1);
        expect(failed[0]).toContain("symmetric and transitive properties imply their pairs");
        expect(failed[0]).toContain(
          "the transitive property DuplicateOf, which Trino cannot close",
        );

        // The views, queried with nothing of the ontology.
        yield* trino.query(`DROP TABLE IF EXISTS "facts"`);
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-1"), -20);
        }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(trino.Engine))));
        expect(
          yield* trino.query(
            `SELECT a.id, a.balance, a.held_by FROM account a JOIN overdrawn o ON o.id = a.id`,
          ),
        ).toEqual([{ id: "a-1", balance: -20, held_by: "sam" }]);

        yield* trino.query(`DROP TABLE IF EXISTS "facts"`);
        yield* eventCase("trino", trino.query);

        yield* stack.destroy();
      }),
    { timeout: 600_000 },
  );
});
