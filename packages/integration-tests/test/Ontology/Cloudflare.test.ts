import * as Cloudflare from "@alchemy.run/cloudflare";
import * as OntologyCloudflare from "@alchemy.run/ontology/Cloudflare";
import * as Lake from "@alchemy.run/ontology/Lake";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Iceberg from "@distilled.cloud/iceberg";
import { Action } from "alchemy/Action";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { apiToken } from "../Cloudflare/Basin/fixtures/pipelines-shared.ts";
import { account, Balance, Bank, customer, HeldBy, SavingsAccount } from "./bank.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const Statements = Cloudflare.Basin.Stream("Statements", { schema: Lake.Row, http: true });

// The rows are the same whatever reads them: only the views are an engine's.
const lake = Lake.layout(Bank, "postgres");
const rows = [
  lake.stated(HeldBy, account("a-1"), customer("sam"), { seq: 1, at: 1_000 }),
  lake.stated(Balance, account("a-1"), 30, { seq: 2, at: 2_000 }),
  lake.stated(Balance, account("a-1"), -20, { seq: 3, at: 3_000 }),
  lake.declared(SavingsAccount, account("a-1"), true, { seq: 4, at: 4_000 }),
  lake.retracted(HeldBy, account("a-1"), undefined, { seq: 5, at: 5_000 }),
];

// A just-created stream's ingest host can take a moment to accept writes.
const ingestRetry = {
  while: (e: { readonly _tag: string }) => e._tag === "Lake.WriteError",
  schedule: Schedule.exponential("1 second"),
  times: 6,
} as const;

test.provider(
  "a lake's rows go through a stream into an Iceberg table",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const token = yield* apiToken;

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("Lake", { forceDestroy: true });
          const catalog = yield* Cloudflare.Basin.Catalog("Catalog", { bucket });
          const statements = yield* Statements;
          const table = yield* Cloudflare.Basin.Sink("Facts", {
            type: "basin_catalog",
            catalog,
            table: { namespace: "bank", name: "facts" },
            rollingPolicy: { intervalSeconds: 10 },
            token,
          });
          const pipeline = yield* Cloudflare.Basin.Pipeline("FactsPipeline", {
            sql: Output.interpolate`INSERT INTO ${table.name} SELECT * FROM ${statements.name}`,
          });

          const State = Action(
            "State",
            Effect.gen(function* () {
              const writer = yield* Lake.Writer;
              // Taking the pipeline orders the writes after it: a stream keeps no rows for a pipeline made later.
              return Effect.fn(function* (_: { readonly pipelineId: string }) {
                yield* writer.write(rows).pipe(Effect.retry(ingestRetry));
                return { written: rows.length };
              });
            }).pipe(
              Effect.provide(OntologyCloudflare.Writer(statements)),
              Effect.provide(Cloudflare.Basin.WriteStreamLocal),
            ),
          );
          const stated = yield* State({ pipelineId: pipeline.pipelineId });
          return { catalogUri: catalog.catalogUri, warehouse: catalog.name, stated };
        }),
      );
      expect(deployed.stated).toEqual({ written: rows.length });

      // The sink rolls a file every ten seconds, and commits it as a snapshot.
      const table = yield* Iceberg.loadTable({ namespace: "bank", table: "facts" }).pipe(
        Effect.map(({ metadata }) => ({
          fields:
            (metadata.schemas ?? []).find(
              (schema) => schema.schema_id === metadata.current_schema_id,
            )?.fields ?? [],
          records: (metadata.snapshots ?? []).find(
            (snapshot) => snapshot.snapshot_id === metadata.current_snapshot_id,
          )?.summary["total-records"],
        })),
        // The table is made by the sink's first commit.
        Effect.catchTag("NoSuchTableException", () =>
          Effect.succeed({ fields: [], records: undefined }),
        ),
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (found) => found.records !== undefined,
          times: 30,
        }),
        Effect.provide(
          Iceberg.fromCatalogConfig({
            uri: deployed.catalogUri,
            warehouse: deployed.warehouse,
            token,
          }),
        ),
      );
      expect(table.records).toEqual(String(rows.length));
      expect(
        Object.fromEntries(table.fields.map((field) => [field.name, field.type])),
      ).toMatchObject({
        term: "string",
        subject: "string",
        op: "string",
        text: "string",
        integer: "long",
        decimal: "double",
        boolean: "boolean",
        seq: "long",
        at: "long",
      });

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:pipelines",
      "provider:cloudflare:r2",
      "live",
    ],
    timeout: 300_000,
  },
);
