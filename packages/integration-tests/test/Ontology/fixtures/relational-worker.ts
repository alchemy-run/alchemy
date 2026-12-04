import * as Cloudflare from "@alchemy.run/cloudflare";
import * as D1 from "@alchemy.run/cloudflare/D1/SQL";
import * as SQL from "@alchemy.run/sql/SQLite";
import * as Turso from "@alchemy.run/turso";
import * as SqliteDoClient from "@effect/sql-sqlite-do/SqliteClient";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { SqlClient } from "effect/sql/SqlClient";
import { type Outcome, relationalCases, runCase } from "../relational.ts";

export const FactsDatabase = Cloudflare.D1.Database("OntologyFacts");

export const FactsTurso = Effect.gen(function* () {
  const group = yield* Turso.Group("OntologyGroup", { location: "aws-us-east-1" });
  return yield* Turso.Database("OntologyTursoFacts", { group: group.name });
});

/** A Durable Object that keeps an ontology's facts in its own SQLite. */
export class FactsObject extends Cloudflare.DurableObject<FactsObject>()(
  "OntologyFactsObject",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      const services = yield* Layer.build(SqliteDoClient.layer({ storage: state.raw.storage }));
      return {
        run: (n: number): Effect.Effect<Outcome> => runCase(n).pipe(Effect.provide(services)),
      };
    });
  }),
) {}

/**
 * A Worker that runs one store case per request on each SQLite it reaches:
 * `GET /d1/<n>`, `GET /object/<n>` and `GET /turso/<n>`.
 */
export default class RelationalWorker extends Cloudflare.Worker<RelationalWorker>()(
  "OntologyRelationalWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const d1 = D1.D1Layer(yield* Cloudflare.D1.QueryDatabase(yield* FactsDatabase));
    const turso = SQL.LibSQLLayer(yield* Turso.Connect(yield* FactsTurso));
    const objects = yield* FactsObject;
    const within = (layer: Layer.Layer<SqlClient, unknown>, n: number) =>
      runCase(n).pipe(
        Effect.provide(layer),
        Effect.catchCause((cause) =>
          Effect.succeed<Outcome>({
            name: relationalCases[n]![0],
            failed: String(cause).slice(0, 4000),
          }),
        ),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://worker");
        const [, where, n] = /^\/(d1|object|turso)\/(\d+)$/.exec(pathname) ?? [];
        if (where === undefined || n === undefined) {
          return yield* HttpServerResponse.json({ cases: relationalCases.length });
        }
        const outcome =
          where === "d1"
            ? yield* within(d1, Number(n))
            : where === "turso"
              ? yield* within(turso, Number(n))
              : yield* objects.getByName("facts").run(Number(n));
        return yield* HttpServerResponse.json(outcome);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide([Cloudflare.D1.QueryDatabaseBinding, Turso.ConnectHttp])),
) {}
