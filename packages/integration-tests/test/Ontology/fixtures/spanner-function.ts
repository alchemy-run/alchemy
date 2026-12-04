import * as GCP from "@alchemy.run/gcp";
import * as OntologyGCP from "@alchemy.run/ontology/GCP";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { eventCase, storeCases } from "../storeCases.ts";

/**
 * A Cloud Run service that keeps a lake in Cloud Spanner and runs one store
 * case per request: `GET /case/<n>`.
 */
export default class SpannerLake extends GCP.Function<SpannerLake>()(
  "SpannerLake",
  { main: import.meta.url, invokerIamDisabled: true },
  Effect.gen(function* () {
    // The smallest an instance goes. It bills by the hour while it stands.
    const instance = yield* GCP.Spanner.Instance("OntologyFacts", {
      config: "regional-us-central1",
      processingUnits: 100,
    });
    const database = yield* GCP.Spanner.Database("OntologyFacts", { instance: instance.name });
    const engine = Layer.succeed(
      Lake.Engine,
      yield* Lake.Engine.pipe(Effect.provide(OntologyGCP.Spanner(database))),
    );
    const cases = Object.entries(storeCases);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://host");
        if (pathname === "/events") {
          const exit = yield* Effect.exit(
            eventCase(
              "spanner",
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
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        GCP.Spanner.ExecuteSqlHttp,
        GCP.Spanner.ExecuteDmlHttp,
        GCP.Spanner.UpdateDdlHttp,
      ),
    ),
  ),
) {}
