import * as Docker from "@alchemy.run/docker";
import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
import { StoreError } from "@alchemy.run/ontology/Store";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy, SavingsAccount } from "./bank.ts";
import { sorted, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

interface Answer {
  readonly results: ReadonlyArray<{
    readonly columns: ReadonlyArray<string>;
    readonly data: ReadonlyArray<{ readonly row: ReadonlyArray<unknown> }>;
  }>;
  readonly errors: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

/** A graph database that speaks openCypher over HTTP: Neo4j's transaction endpoint. */
const Neo4j = (port: number, client: HttpClient.HttpClient) =>
  Layer.succeed(
    PropertyGraph.Database,
    (() => {
      return {
        query: (statement, parameters = {}) =>
          client
            .execute(
              HttpClientRequest.post(`http://127.0.0.1:${port}/db/neo4j/tx/commit`).pipe(
                HttpClientRequest.bodyJsonUnsafe({ statements: [{ statement, parameters }] }),
              ),
            )
            .pipe(
              Effect.flatMap((response) => response.json),
              Effect.mapError(
                (cause) => new StoreError({ message: `Neo4j refused: ${statement}`, cause }),
              ),
              Effect.flatMap((body) => {
                const answer = body as unknown as Answer;
                const [error] = answer.errors;
                if (error) {
                  return Effect.fail(
                    new StoreError({ message: `${error.code}: ${error.message} in ${statement}` }),
                  );
                }
                const [result] = answer.results;
                return Effect.succeed(
                  (result?.data ?? []).map(({ row }) =>
                    Object.fromEntries(result!.columns.map((column, i) => [column, row[i]])),
                  ),
                );
              }),
            ),
      };
    })(),
  );

describe("Ontology in a property graph", { tags: ["provider:docker", "local"] }, () => {
  test.provider(
    "answers every store case as the in-memory store does, and is a graph anyone can traverse",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const db = yield* stack.deploy(
          Docker.Container("Neo4j", {
            image: "neo4j:5-community",
            environment: { NEO4J_AUTH: "none" },
            ports: [{ external: 0, internal: 7474 }],
            start: true,
          }),
        );
        const Graph = Neo4j(db.ports["7474/tcp"]!, yield* HttpClient.HttpClient);
        const cypher = (statement: string) =>
          Effect.gen(function* () {
            const database = yield* PropertyGraph.Database;
            return yield* database.query(statement);
          }).pipe(Effect.provide(Graph));
        // The server takes a while to open its port.
        yield* cypher("RETURN 1 AS ok").pipe(
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 90 }),
        );

        const failed: Array<string> = [];
        for (const [name, run] of Object.entries(storeCases)) {
          // Each case starts with no facts.
          yield* cypher("MATCH (n) DETACH DELETE n");
          const exit = yield* Effect.exit(
            run((ontology) => PropertyGraph.Store(ontology).pipe(Layer.provide(Graph))),
          );
          if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
        }
        expect(failed).toEqual([]);

        // The graph itself, read with nothing of the ontology.
        yield* cypher("MATCH (n) DETACH DELETE n");
        yield* Effect.gen(function* () {
          const store = yield* Bank.Store;
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(HeldBy, account("a-2"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-2"), -20);
          yield* store.declare(SavingsAccount, account("a-1"));
        }).pipe(Effect.provide(PropertyGraph.Store(Bank).pipe(Layer.provide(Graph))));
        const overdrawn = yield* cypher(
          "MATCH (a:Account)-[:HeldBy]->(c:Customer {id: 'sam'}) WHERE a.Balance < 0 RETURN a.id AS id",
        );
        expect(overdrawn).toEqual([{ id: "a-2" }]);
        const savings = yield* cypher("MATCH (a:SavingsAccount) RETURN a.id AS id");
        expect(sorted(savings.map((row) => row.id))).toEqual(["a-1"]);

        yield* stack.destroy();
      }),
    { timeout: 240_000 },
  );
});
