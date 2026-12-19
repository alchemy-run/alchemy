import * as Docker from "@alchemy.run/docker";
import * as Ontology from "@alchemy.run/ontology";
import * as OntologyBolt from "@alchemy.run/ontology/Bolt";
import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Account, account, Balance, Bank, customer, HeldBy, SavingsAccount } from "./bank.ts";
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

    // A value that is replaced is replaced in one statement: nothing is between the two.
    yield* cypher("MATCH (n) DETACH DELETE n");
    const asked: Array<string> = [];
    const Counting = Layer.effect(
      PropertyGraph.Database,
      Effect.map(PropertyGraph.Database, (database) => ({
        query: (statement: string, parameters?: Record<string, unknown>) => {
          asked.push(statement);
          return database.query(statement, parameters);
        },
      })),
    ).pipe(Layer.provide(Graph));
    yield* Effect.gen(function* () {
      const store = yield* Bank.Store;
      yield* store.assert(HeldBy, account("a-1"), customer("sam"));
      asked.length = 0;
      yield* store.assert(HeldBy, account("a-1"), customer("kim"));
      expect(asked).toHaveLength(1);
      expect(yield* store.values(HeldBy, account("a-1"))).toEqual([customer("kim")]);
    }).pipe(Effect.provide(PropertyGraph.Store(Bank).pipe(Layer.provide(Counting))));

    // Many writes are one statement for each property and class they are about.
    yield* cypher("MATCH (n) DETACH DELETE n");
    yield* Effect.gen(function* () {
      const store = yield* Bank.Store;
      asked.length = 0;
      yield* store.apply(
        Array.from({ length: 40 }, (_, i) => [
          {
            _tag: "Assert" as const,
            property: HeldBy,
            subject: account(`a-${i}`),
            value: customer("sam"),
          },
          { _tag: "Assert" as const, property: Balance, subject: account(`a-${i}`), value: 0 },
          { _tag: "Assert" as const, property: Balance, subject: account(`a-${i}`), value: i },
          // Held by sam, then by kim: the later holder is the one it has.
          ...(i === 7
            ? [
                {
                  _tag: "Assert" as const,
                  property: HeldBy,
                  subject: account("a-7"),
                  value: customer("kim"),
                },
              ]
            : []),
          { _tag: "Declare" as const, class: SavingsAccount, individual: account(`a-${i}`) },
        ]).flat(),
      );
      expect(asked).toHaveLength(3);
      expect(yield* store.values(Balance, account("a-39"))).toEqual([39]);
      expect(yield* store.values(HeldBy, account("a-7"))).toEqual([customer("kim")]);
      expect(yield* store.subjects(HeldBy, customer("sam"))).toHaveLength(39);
      expect(yield* store.members(SavingsAccount)).toHaveLength(40);
    }).pipe(Effect.provide(PropertyGraph.Store(Bank).pipe(Layer.provide(Counting))));

    // A value taken back leaves no node behind that holds only it.
    const Tagged = Ontology.Property("Tagged", Account, Schema.String);
    const Tags = Ontology.Graph("Tags", { properties: [Tagged] });
    yield* cypher("MATCH (n) DETACH DELETE n");
    yield* Effect.gen(function* () {
      const store = yield* Tags.Store;
      yield* store.assert(Tagged, account("a-1"), "joint");
      yield* store.assert(Tagged, account("a-1"), "savings");
      yield* store.assert(Tagged, account("a-2"), "savings");
      yield* store.retract(Tagged, account("a-1"), "joint");
      yield* store.retract(Tagged, account("a-1"), "savings");
      expect(yield* store.values(Tagged, account("a-2"))).toEqual(["savings"]);
    }).pipe(Effect.provide(PropertyGraph.Store(Tags).pipe(Layer.provide(Graph))));
    const literals = yield* cypher("MATCH (v:Literal) RETURN v.value AS value");
    expect(literals).toEqual([{ value: "savings" }]);

    // A property named as the store names a node's own is refused, not written over it.
    const Id = Ontology.Property("id", Account, Schema.String).pipe(Ontology.functional);
    const Declared = Ontology.Property("declared Account", Account, Schema.String).pipe(
      Ontology.functional,
    );
    const Clash = Ontology.Graph("Clash", { properties: [Id, Declared] });
    yield* cypher("MATCH (n) DETACH DELETE n");
    yield* Effect.gen(function* () {
      const store = yield* Clash.Store;
      for (const [property, name] of [
        [Id, "id"],
        [Declared, "declared Account"],
      ] as const) {
        const refused = yield* store.assert(property, account("a-1"), "x").pipe(Effect.flip);
        expect(refused.message).toContain(`"${name}"`);
      }
    }).pipe(Effect.provide(PropertyGraph.Store(Clash).pipe(Layer.provide(Graph))));
    expect(yield* cypher("MATCH (n) RETURN n.id AS id")).toEqual([]);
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
