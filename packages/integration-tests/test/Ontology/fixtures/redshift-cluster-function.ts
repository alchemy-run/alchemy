import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Redshift from "@alchemy.run/aws/Redshift";
import * as RedshiftData from "@alchemy.run/aws/RedshiftData";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { eventCase, storeCases } from "../storeCases.ts";

export class RedshiftClusterFunction extends Lambda.Function<Lambda.Function>()(
  "RedshiftClusterFunction",
) {}

/**
 * A Lambda that keeps a lake in a provisioned Redshift cluster and runs one
 * store case per request: `GET /case/<n>`.
 */
export default RedshiftClusterFunction.make(
  {
    main: path.resolve(import.meta.dirname, "redshift-cluster-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(600),
    memorySize: 512,
  },
  Effect.gen(function* () {
    // The smallest a cluster goes. It bills by the hour while it stands.
    const cluster = yield* Redshift.Cluster("LakeCluster", {
      nodeType: "ra3.large",
      numberOfNodes: 1,
      manageMasterPassword: true,
      publiclyAccessible: false,
    });
    const engine = Layer.succeed(
      Lake.Engine,
      yield* Lake.Engine.pipe(Effect.provide(OntologyAWS.Redshift(cluster))),
    );
    const cases = Object.entries(storeCases);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.originalUrl);
        if (pathname === "/events") {
          const exit = yield* Effect.exit(
            eventCase(
              "redshift",
              (sql) =>
                Effect.flatMap(Lake.Engine, (lake) => lake.query(sql)).pipe(Effect.provide(engine)),
              { table: "facts_events" },
            ),
          );
          return yield* HttpServerResponse.json({
            name: "an event is a view with a column per field",
            failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
          });
        }
        const n = /^\/case\/(\d+)$/.exec(pathname)?.[1];
        if (n === undefined) return yield* HttpServerResponse.json({ cases: cases.length });
        const [name, run] = cases[Number(n)]!;
        // Each case has its own table, so none reads another's rows.
        const exit = yield* Effect.exit(
          run((ontology) =>
            Lake.EngineStore(ontology, { table: `facts_${n}` }).pipe(Layer.provide(engine)),
          ),
        );
        return yield* HttpServerResponse.json({
          name,
          failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(RedshiftData.StatementsHttp)),
);
