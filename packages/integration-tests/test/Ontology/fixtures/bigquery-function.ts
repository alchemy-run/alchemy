import * as GCP from "@alchemy.run/gcp";
import * as BigQuery from "@alchemy.run/gcp/BigQuery";
import * as OntologyGCP from "@alchemy.run/ontology/GCP";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { account, Balance, Bank, customer, HeldBy, Overdrawn } from "../bank.ts";

// The rows are the same whatever reads them: only the views are an engine's.
const layout = Lake.layout(Bank, "bigquery");
const rows = [
  layout.stated(HeldBy, account("a-1"), customer("sam"), { seq: 1, at: 1_000 }),
  layout.stated(Balance, account("a-1"), 30, { seq: 2, at: 2_000 }),
  layout.stated(Balance, account("a-1"), -20, { seq: 3, at: 3_000 }),
];

/** A Cloud Run service that writes a lake's rows to BigQuery and asks it what they mean. */
export default class BigQueryLake extends GCP.Function<BigQueryLake>()(
  "BigQueryLake",
  { main: import.meta.url, invokerIamDisabled: true },
  Effect.gen(function* () {
    const lake = yield* OntologyGCP.DataLake(Bank, { location: "US-CENTRAL1", forceDestroy: true });
    const writer = yield* Lake.Writer.pipe(Effect.provide(OntologyGCP.Writer(lake.table)));
    const store = yield* Bank.Store.pipe(
      Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(OntologyGCP.BigQuery(lake)))),
      // The bank's ontology has nothing a lake cannot hold.
      Effect.orDie,
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://host");
        if (request.method === "POST" && pathname === "/state") {
          yield* writer.write(rows);
          return yield* HttpServerResponse.json({ written: rows.length });
        }
        if (pathname === "/overdrawn") {
          return yield* HttpServerResponse.json({
            overdrawn: yield* store.members(Overdrawn),
            balance: yield* store.values(Balance, account("a-1")),
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }).pipe(
        // What BigQuery refused is the answer, so the test can say why.
        Effect.catchTag(["StoreError", "Lake.WriteError"], (error) =>
          HttpServerResponse.json({ error: error.message }, { status: 500 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(BigQuery.QueryHttp, BigQuery.InsertAllHttp))),
) {}
