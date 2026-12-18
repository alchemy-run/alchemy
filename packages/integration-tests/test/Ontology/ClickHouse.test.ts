import * as Docker from "@alchemy.run/docker";
import * as OntologyClickHouse from "@alchemy.run/ontology/ClickHouse";
import * as Lake from "@alchemy.run/ontology/Lake";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy } from "./bank.ts";
import { eventCase, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

const PASSWORD = "ontology";

describe("Ontology in ClickHouse", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "answers the store cases as the in-memory store does",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("ClickHouse", {
            image: "clickhouse/clickhouse-server:26.11",
            environment: { CLICKHOUSE_PASSWORD: PASSWORD },
            ports: [{ external: 0, internal: 8123 }],
            start: true,
          }),
        );
        const clickhouse = OntologyClickHouse.Engine({
          url: `http://127.0.0.1:${db.ports["8123/tcp"]!}`,
          password: Redacted.make(PASSWORD),
        }).pipe(Layer.provide(FetchHttpClient.layer));
        const query = (sql: string) =>
          Effect.flatMap(Lake.Engine, (engine) => engine.query(sql)).pipe(
            Effect.provide(clickhouse),
          );
        // The server answers before it has finished starting.
        yield* query("SELECT 1 AS ok").pipe(
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );

        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          // Each case starts with no facts: its ontology's views, over an empty table.
          yield* query(`DROP TABLE IF EXISTS "facts"`);
          const exit = yield* Effect.exit(
            run((ontology) => Lake.EngineStore(ontology).pipe(Layer.provide(clickhouse))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        // ClickHouse takes a recursive query only at the top of a statement.
        expect(failed).toHaveLength(1);
        expect(failed[0]).toContain(
          "the transitive property DuplicateOf, which ClickHouse cannot close",
        );

        // The views, queried with nothing of the ontology.
        yield* query(`DROP TABLE IF EXISTS "facts"`);
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-1"), -20);
        }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(clickhouse))));
        expect(
          yield* query(
            `SELECT a.id AS id, a.balance AS balance, a.held_by AS held_by FROM account a JOIN overdrawn o ON o.id = a.id`,
          ),
        ).toEqual([{ id: "a-1", balance: -20, held_by: "sam" }]);

        yield* query(`DROP TABLE IF EXISTS "facts"`);
        yield* eventCase("clickhouse", query);

        yield* stack.destroy();
      }),
    { timeout: 600_000 },
  );
});
