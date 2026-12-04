import * as GCP from "@alchemy.run/gcp";
import * as OntologyGCP from "@alchemy.run/ontology/GCP";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { storeCases } from "../storeCases.ts";

/**
 * A Cloud Run service that keeps an ontology's facts in Cloud Spanner and runs one store
 * case per request: `GET /case/<n>`.
 */
export default class SpannerLake extends GCP.Function<SpannerLake>()(
  "SpannerLake",
  { main: import.meta.url, invokerIamDisabled: true },
  Effect.gen(function* () {
    // The smallest an instance goes. It bills by the hour while it stands.
    const instance = yield* GCP.Spanner.Instance("OntologyInstance", {
      config: "regional-us-central1",
      processingUnits: 100,
    });
    const database = yield* GCP.Spanner.Database("OntologyFacts", { instance: instance.name });
    const cases = Object.entries(storeCases);
    // Built once: each case's store is a Layer over the same three bindings.
    const bindings = yield* Effect.context<
      GCP.Spanner.ExecuteSql | GCP.Spanner.ExecuteDml | GCP.Spanner.UpdateDdl
    >();
    const query = yield* GCP.Spanner.ExecuteSql(database);
    const updateDdl = yield* GCP.Spanner.UpdateDdl(database);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://host");
        const n = /^\/case\/(\d+)$/.exec(pathname)?.[1];
        if (n === undefined) return yield* HttpServerResponse.json({ cases: cases.length });
        const [name, run] = cases[Number(n)]!;
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            // Each case starts with no facts: every view, index and table is dropped.
            const found = yield* query({
              sql:
                "SELECT 'VIEW' AS kind, t.table_name AS name, '' AS owner FROM information_schema.tables t WHERE t.table_schema = '' AND t.table_type = 'VIEW' " +
                "UNION ALL SELECT 'INDEX' AS kind, i.index_name AS name, i.table_name AS owner FROM information_schema.indexes i WHERE i.table_schema = '' AND i.index_type = 'INDEX' " +
                "UNION ALL SELECT 'TABLE' AS kind, t.table_name AS name, '' AS owner FROM information_schema.tables t WHERE t.table_schema = '' AND t.table_type = 'BASE TABLE'",
            });
            const rows = (found.rows ?? []) as ReadonlyArray<ReadonlyArray<string>>;
            const drops = ["VIEW", "INDEX", "TABLE"].flatMap((kind) =>
              rows.filter((row) => row[0] === kind).map((row) => `DROP ${kind} \`${row[1]}\``),
            );
            yield* updateDdl(drops);
            yield* run((ontology) =>
              OntologyGCP.SpannerStore(ontology, database).pipe(
                Layer.provide(Layer.succeedContext(bindings)),
              ),
            );
          }),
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
