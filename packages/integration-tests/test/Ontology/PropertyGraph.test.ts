import * as Docker from "@alchemy.run/docker";
import * as OntologyBolt from "@alchemy.run/ontology/Bolt";
import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy, SavingsAccount } from "./bank.ts";
import { sorted, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: Docker.providers() });

/** Every store case, then the graph itself, on whatever `Graph` reaches. */
const graphCases = (Graph: Layer.Layer<PropertyGraph.Database>) =>
  Effect.gen(function* () {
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
  });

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
        yield* graphCases(
          PropertyGraph.Neo4j({ url: `http://127.0.0.1:${db.ports["7474/tcp"]!}` }).pipe(
            Layer.provide(FetchHttpClient.layer),
          ),
        );

        yield* stack.destroy();
      }),
    { timeout: 240_000 },
  );

  test.provider(
    "answers every store case over Bolt, in Neo4j and in Memgraph",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const neo4j = yield* Docker.Container("Neo4jBolt", {
              image: "neo4j:5-community",
              environment: { NEO4J_AUTH: "none" },
              ports: [{ external: 0, internal: 7687 }],
              start: true,
            });
            const memgraph = yield* Docker.Container("Memgraph", {
              image: "memgraph/memgraph:3.7.2",
              ports: [{ external: 0, internal: 7687 }],
              start: true,
            });
            return { neo4j: neo4j.ports, memgraph: memgraph.ports };
          }),
        );
        yield* graphCases(
          OntologyBolt.Database({ url: `bolt://127.0.0.1:${deployed.neo4j["7687/tcp"]!}` }),
        );
        yield* graphCases(
          OntologyBolt.Database({ url: `bolt://127.0.0.1:${deployed.memgraph["7687/tcp"]!}` }),
        );
        yield* stack.destroy();
      }),
    { timeout: 600_000 },
  );
});
