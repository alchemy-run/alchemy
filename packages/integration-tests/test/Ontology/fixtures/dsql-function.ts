import * as DSQL from "@alchemy.run/aws/DSQL";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as PgClient from "@effect/sql-pg/PgClient";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { SqlClient } from "effect/sql/SqlClient";
import path from "pathe";
import { type Outcome, relationalCases, runCase } from "../relational.ts";

export class DsqlFunction extends Lambda.Function<Lambda.Function>()("OntologyDsqlFunction") {}

/**
 * A Lambda that keeps an ontology's facts in Aurora DSQL and runs one store
 * case per request: `GET /case/<n>`.
 */
export default DsqlFunction.make(
  {
    main: path.resolve(import.meta.dirname, "dsql-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(300),
    memorySize: 512,
  },
  Effect.gen(function* () {
    const cluster = yield* DSQL.Cluster("OntologyFacts", {});
    const conn = yield* DSQL.Connect(cluster, { admin: true });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const n = /^\/case\/(\d+)$/.exec(new URL(request.originalUrl).pathname)?.[1];
        if (n === undefined) {
          return yield* HttpServerResponse.json({ cases: relationalCases.length });
        }
        const info = yield* conn;
        const client = Layer.effect(SqlClient, PgClient.PgClient).pipe(
          Layer.provide(PgClient.layer({ url: info.url, maxConnections: 1 })),
        );
        const outcome = yield* runCase(Number(n)).pipe(
          Effect.provide(client),
          Effect.catchCause((cause) =>
            Effect.succeed<Outcome>({
              name: relationalCases[Number(n)]![0],
              failed: String(cause).slice(0, 4000),
            }),
          ),
        );
        return yield* HttpServerResponse.json(outcome);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(DSQL.ConnectHttp)),
);
