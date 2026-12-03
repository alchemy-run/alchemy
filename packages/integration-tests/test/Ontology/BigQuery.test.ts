import * as GCP from "@alchemy.run/gcp";
import { decodeRows } from "@alchemy.run/gcp/BigQuery/Rows";
import * as OntologyGCP from "@alchemy.run/ontology/GCP";
import * as Lake from "@alchemy.run/ontology/Lake";
import { StoreError } from "@alchemy.run/ontology/Store";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as bigquery from "@distilled.cloud/gcp/bigquery_v2";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { account, Balance, Bank, customer, HeldBy } from "./bank.ts";
import BigQueryLake from "./fixtures/bigquery-function.ts";
import { eventCase, storeCases } from "./storeCases.ts";

const { test } = Test.make({ providers: GCP.providers() });

class NotReady extends Data.TaggedError("NotReady")<{ readonly message: string }> {}

// A fresh service URL, and the service account's new grants, take a while to serve.
const json = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(new NotReady({ message: `${response.status}: ${body}` })),
          ),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotReady",
      schedule: Schedule.spaced("5 seconds"),
      times: 12,
    }),
  );

test.provider(
  "a lake's rows are streamed into BigQuery, and BigQuery answers what they mean",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const host = yield* BigQueryLake;
          return { uri: host.uri };
        }),
      );
      const url = deployed.uri!.replace(/\/+$/, "");

      expect(yield* json(HttpClientRequest.post(`${url}/state`))).toEqual({ written: 3 });
      expect(yield* json(HttpClientRequest.get(`${url}/overdrawn`))).toEqual({
        overdrawn: ["a-1"],
        balance: [-20],
      });

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:bigquery", "live"], timeout: 900_000 },
);

// Each case is dozens of query jobs: minutes in all.
test.provider.skipIf(!!process.env.FAST)(
  "BigQuery answers the store cases as the in-memory store does",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const dataset = yield* stack.deploy(
        GCP.BigQuery.Dataset("Lake", { location: "US-CENTRAL1", forceDestroy: true }),
      );
      const context = yield* Effect.context<never>();
      const query = (sql: string) =>
        bigquery
          .queryJobs({
            query: sql,
            useLegacySql: false,
            location: dataset.location,
            defaultDataset: { projectId: dataset.project, datasetId: dataset.datasetId },
            timeoutMs: 120_000,
            projectId: dataset.project,
          })
          .pipe(
            Effect.map((response) => decodeRows(response.schema, response.rows)),
            Effect.mapError(
              (cause) =>
                new StoreError({
                  message: `BigQuery refused (${String((cause as { message?: string }).message)}): ${sql}`,
                  cause,
                }),
            ),
            Effect.provideContext(context),
          ) as unknown as Effect.Effect<ReadonlyArray<Record<string, unknown>>, StoreError>;
      const engine = Layer.succeed(Lake.Engine, {
        dialect: "bigquery" as const,
        schema: Effect.succeed(`${dataset.project}.${dataset.datasetId}`),
        query,
      });

      const failed: Array<string> = [];
      let n = 0;
      for (const [name, run] of Object.entries(storeCases)) {
        // BigQuery limits how often one table is made again: each case has its own.
        const table = `facts_${n++}`;
        const exit = yield* Effect.exit(
          run((ontology) => Lake.EngineStore(ontology, { table }).pipe(Layer.provide(engine))),
        );
        if (exit._tag === "Failure") failed.push(`${name}: ${String(exit.cause)}`);
      }
      expect(failed).toHaveLength(1);
      expect(failed[0]).toContain(
        "the transitive property DuplicateOf, which BigQuery cannot close",
      );

      yield* Effect.gen(function* () {
        const store = yield* Bank.Store;
        yield* store.assert(HeldBy, account("a-1"), customer("sam"));
        yield* store.assert(Balance, account("a-1"), 30);
        yield* store.assert(Balance, account("a-1"), -20);
      }).pipe(
        Effect.provide(Lake.EngineStore(Bank, { table: "facts" }).pipe(Layer.provide(engine))),
      );
      expect(
        yield* query(
          "SELECT a.id, a.balance, a.held_by FROM account a JOIN overdrawn o ON o.id = a.id",
        ),
      ).toEqual([{ id: "a-1", balance: -20, held_by: "sam" }]);

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:bigquery", "live"], timeout: 900_000 },
);

test.provider(
  "a lake kept as Iceberg files in Cloud Storage is read and written by BigQuery",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const lake = yield* stack.deploy(
        OntologyGCP.DataLake(Bank, { location: "US-CENTRAL1", iceberg: true, forceDestroy: true }),
      );
      expect(lake.table.biglakeConfiguration?.storageUri).toEqual(
        `gs://${lake.bucket!.bucketName}/facts/`,
      );
      const unchanged = yield* stack.plan(
        OntologyGCP.DataLake(Bank, { location: "US-CENTRAL1", iceberg: true, forceDestroy: true }),
      );
      expect(unchanged.resources.BankFacts?.action).toBe("noop");

      const context = yield* Effect.context<never>();
      const query = (sql: string) =>
        bigquery
          .queryJobs({
            query: sql,
            useLegacySql: false,
            location: lake.dataset.location,
            defaultDataset: { projectId: lake.dataset.project, datasetId: lake.dataset.datasetId },
            timeoutMs: 120_000,
            projectId: lake.dataset.project,
          })
          .pipe(
            Effect.map((response) => decodeRows(response.schema, response.rows)),
            Effect.mapError(
              (cause) =>
                new StoreError({
                  message: `BigQuery refused (${String((cause as { message?: string }).message)}): ${sql}`,
                  cause,
                }),
            ),
            Effect.provideContext(context),
          ) as unknown as Effect.Effect<ReadonlyArray<Record<string, unknown>>, StoreError>;
      const engine = Layer.succeed(Lake.Engine, {
        dialect: "bigquery" as const,
        schema: Effect.succeed(`${lake.dataset.project}.${lake.dataset.datasetId}`),
        table: Effect.succeed("`facts`"),
        query,
      });
      yield* Effect.gen(function* () {
        const store = yield* Bank.Store;
        yield* store.assert(HeldBy, account("a-1"), customer("sam"));
        yield* store.assert(Balance, account("a-1"), -20);
        expect(yield* store.values(Balance, account("a-1"))).toEqual([-20]);
      }).pipe(Effect.provide(Lake.EngineStore(Bank).pipe(Layer.provide(engine))));
      expect(yield* query("SELECT id FROM overdrawn")).toEqual([{ id: "a-1" }]);

      // An event kept in the lake is a view with a column per field.
      yield* eventCase("bigquery", query, {
        schema: `${lake.dataset.project}.${lake.dataset.datasetId}`,
      });

      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:bigquery", "live"], timeout: 900_000 },
);
