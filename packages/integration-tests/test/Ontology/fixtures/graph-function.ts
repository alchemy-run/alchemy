import * as Lambda from "@alchemy.run/aws/Lambda";
import * as NeptuneGraph from "@alchemy.run/aws/NeptuneGraph";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { account, Balance, Bank, customer, HeldBy, Overdrawn, SavingsAccount } from "../bank.ts";

export class GraphFunction extends Lambda.Function<Lambda.Function>()("GraphFunction") {}

/**
 * A Lambda that keeps the bank's facts in a Neptune Analytics graph:
 * `POST /state` states them, `GET /overdrawn` asks the store, and
 * `GET /traverse` asks the graph in openCypher.
 */
export default GraphFunction.make(
  {
    main: path.resolve(import.meta.dirname, "graph-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(60),
  },
  Effect.gen(function* () {
    // The smallest graph there is, reached over the public endpoint with IAM.
    const graph = yield* NeptuneGraph.Graph("Bank", {
      provisionedMemory: 16,
      publicConnectivity: true,
      replicaCount: 0,
      deletionProtection: false,
    });
    const Database = OntologyAWS.Neptune(graph);
    const { store, database } = yield* Effect.gen(function* () {
      return { store: yield* Bank.Store, database: yield* PropertyGraph.Database };
    }).pipe(Effect.provide(Layer.provideMerge(PropertyGraph.Store(Bank), Database)));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.originalUrl);
        if (request.method === "POST" && pathname === "/state") {
          yield* database.query("MATCH (n) DETACH DELETE n");
          yield* store.assert(HeldBy, account("a-1"), customer("sam"));
          yield* store.assert(HeldBy, account("a-2"), customer("kim"));
          yield* store.assert(HeldBy, account("a-2"), customer("sam"));
          yield* store.assert(Balance, account("a-1"), 30);
          yield* store.assert(Balance, account("a-2"), 5);
          yield* store.assert(Balance, account("a-2"), -20);
          yield* store.declare(SavingsAccount, account("a-1"));
          return yield* HttpServerResponse.json({ stated: true });
        }
        if (pathname === "/overdrawn") {
          return yield* HttpServerResponse.json({
            overdrawn: yield* store.members(Overdrawn),
            heldBy: yield* store.values(HeldBy, account("a-2")),
            violations: (yield* store.violations).map((violation) => violation.rule),
          });
        }
        if (pathname === "/traverse") {
          return yield* HttpServerResponse.json({
            overdrawn: yield* database.query(
              "MATCH (a:Account)-[:HeldBy]->(c:Customer {id: 'sam'}) WHERE a.Balance < 0 RETURN a.id AS id",
            ),
            savings: yield* database.query("MATCH (a:SavingsAccount) RETURN a.id AS id"),
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(NeptuneGraph.ExecuteQueryHttp)),
);
