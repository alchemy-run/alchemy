import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as OntologyCloudflare from "@alchemy.run/ontology/Cloudflare";
import * as Lake from "@alchemy.run/ontology/Lake";
import * as OntologyTrino from "@alchemy.run/ontology/Trino";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Iceberg from "@distilled.cloud/iceberg";
import { Action } from "alchemy/Action";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { apiToken, r2Credentials } from "../Cloudflare/Basin/fixtures/pipelines-shared.ts";
import { account, Balance, Bank, customer, HeldBy, Overdrawn, SavingsAccount } from "./bank.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), Docker.providers()),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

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
  "a lake's rows go through a stream into an Iceberg table, and Trino answers what they mean",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const token = yield* apiToken;

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const lake = yield* OntologyCloudflare.DataLake(Bank, {
            token,
            http: true,
            intervalSeconds: 10,
            forceDestroy: true,
          });
          const { catalog, pipeline } = lake;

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
              Effect.provide(OntologyCloudflare.Writer(lake.stream)),
              Effect.provide(Cloudflare.Basin.WriteStreamLocal),
            ),
          );
          const stated = yield* State({ pipelineId: pipeline.pipelineId });
          return {
            catalogUri: catalog.catalogUri,
            warehouse: catalog.name,
            accountId: catalog.accountId,
            stated,
          };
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

      // Any engine that speaks Iceberg's REST catalog reads the table. Trino,
      // with the catalog as `r2`, answers the ontology's reads over it.
      const files = yield* r2Credentials;
      const trino = yield* stack.deploy(
        Effect.gen(function* () {
          yield* OntologyCloudflare.DataLake(Bank, {
            token,
            http: true,
            intervalSeconds: 10,
            forceDestroy: true,
          });
          return yield* Docker.Container("Trino", {
            image: "trinodb/trino:476",
            entrypoint: "sh",
            command: [
              "-c",
              'printf "%s" "$R2_CATALOG" > /etc/trino/catalog/r2.properties && exec /usr/lib/trino/bin/run-trino',
            ],
            environment: {
              R2_CATALOG: Redacted.make(
                [
                  "connector.name=iceberg",
                  "iceberg.catalog.type=rest",
                  `iceberg.rest-catalog.uri=${deployed.catalogUri}`,
                  `iceberg.rest-catalog.warehouse=${deployed.warehouse}`,
                  "iceberg.rest-catalog.security=OAUTH2",
                  `iceberg.rest-catalog.oauth2.token=${Redacted.value(token)}`,
                  "fs.native-s3.enabled=true",
                  `s3.endpoint=https://${deployed.accountId}.r2.cloudflarestorage.com`,
                  "s3.region=auto",
                  "s3.path-style-access=true",
                  `s3.aws-access-key=${Redacted.value(files.accessKeyId)}`,
                  `s3.aws-secret-key=${Redacted.value(files.secretAccessKey)}`,
                ].join("\n"),
              ),
            },
            ports: [{ external: 0, internal: 8080 }],
            start: true,
          });
        }),
      );
      const engine = OntologyTrino.Engine({
        url: `http://127.0.0.1:${trino.ports["8080/tcp"]!}`,
        user: "test",
        catalog: "memory",
        schema: "default",
      }).pipe(Layer.provide(FetchHttpClient.layer));
      yield* Effect.flatMap(Lake.Engine, (lake) =>
        lake.query(`SELECT COUNT(*) AS n FROM "r2"."bank"."facts"`),
      ).pipe(
        Effect.provide(engine),
        // The server answers before a node is there to scan a table.
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 90 }),
      );
      yield* Effect.gen(function* () {
        const store = yield* Bank.Store;
        expect(yield* store.values(Balance, account("a-1"))).toEqual([-20]);
        expect(yield* store.values(HeldBy, account("a-1"))).toEqual([]);
        expect(yield* store.members(Overdrawn)).toEqual(["a-1"]);
      }).pipe(
        Effect.provide(
          Lake.EngineStore(Bank, { from: `"r2"."bank"."facts"` }).pipe(Layer.provide(engine)),
        ),
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:pipelines",
      "provider:cloudflare:r2",
      "provider:docker",
      "live",
    ],
    timeout: 600_000,
  },
);
