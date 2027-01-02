import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { MinimumLogLevel } from "effect/References";
import { apiToken, PageView } from "./fixtures/pipelines-shared.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const getPipeline = (accountId: string, pipelineId: string) =>
  pipelines.getPipeline({ accountId, pipelineId });

/**
 * The whole Basin topology in one deploy: a typed stream, a catalog sink
 * that takes the Catalog resource (so it is created after the catalog),
 * and the SQL pipeline between them.
 */
const lakehouse = (
  sql: (stream: string, sink: string) => string,
  options: { sinkRollingInterval?: number; sinkFormat?: Cloudflare.Basin.SinkFormat } = {},
) =>
  Effect.gen(function* () {
    const token = yield* apiToken;
    const bucket = yield* Cloudflare.R2.Bucket("LakeBucket", { forceDestroy: true });
    const catalog = yield* Cloudflare.Basin.Catalog("Catalog", {
      bucket,
    });
    const stream = yield* Cloudflare.Basin.Stream("PageViews", { schema: PageView });
    const sink = yield* Cloudflare.Basin.Sink("PageViewTable", {
      type: "basin_catalog",
      catalog,
      table: { namespace: "web", name: "page_views" },
      token,
      format: options.sinkFormat,
      ...(options.sinkRollingInterval !== undefined
        ? { rollingPolicy: { intervalSeconds: options.sinkRollingInterval } }
        : {}),
    });
    const pipeline = yield* Cloudflare.Basin.Pipeline("Etl", {
      sql: Output.all(stream.name, sink.name).pipe(
        Output.map(([streamName, sinkName]) => sql(streamName, sinkName)),
      ),
    });
    return { stream, sink, pipeline };
  });

const passthrough = (stream: string, sink: string) => `INSERT INTO ${sink} SELECT * FROM ${stream}`;

test.provider(
  "SQL is validated during plan; whitespace-only changes are a no-op",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      yield* stack.destroy();

      const deployed = yield* stack.deploy(lakehouse(passthrough));
      expect(deployed.sink.type).toEqual("basin_catalog");
      expect(deployed.pipeline.pipelineId).toBeTruthy();

      // Reformatted SQL is the same statement.
      const reformatted = yield* stack.plan(
        lakehouse((stream, sink) => `  INSERT INTO ${sink}\n    SELECT *\n    FROM ${stream};  `),
      );
      expect(reformatted.resources.Etl!.action).toEqual("noop");
      const equivalentSink = yield* stack.plan(
        lakehouse(passthrough, { sinkRollingInterval: 300 }),
      );
      expect(equivalentSink.resources.PageViewTable!.action).toEqual("noop");

      // Invalid SQL fails the plan — before the running pipeline is deleted.
      const invalid = yield* stack
        .plan(lakehouse((stream, sink) => `INSERT INTO ${sink} SELEC * FROM ${stream}`))
        .pipe(Effect.exit);
      expect(Exit.isFailure(invalid)).toBe(true);
      expect(String(Exit.isFailure(invalid) ? invalid.cause : "")).toContain("invalid SQL");

      // A valid change is a replacement.
      const filtered = yield* stack.plan(
        lakehouse((stream, sink) => `INSERT INTO ${sink} SELECT * FROM ${stream} WHERE url != ''`),
      );
      expect(filtered.resources.Etl!.action).toEqual("replace");

      // A catalog sink's first write creates its Iceberg table. Once that
      // table exists, Cloudflare refuses to recreate a sink for it.
      // An immutable change must fail in plan rather than deleting the
      // working sink and then discovering that create cannot succeed.
      const rejectedSink = yield* stack
        .plan(lakehouse(passthrough, { sinkFormat: { type: "parquet", compression: "gzip" } }))
        .pipe(Effect.exit);
      expect(Exit.isFailure(rejectedSink)).toBe(true);
      expect(String(Exit.isFailure(rejectedSink) ? rejectedSink.cause : "")).toContain(
        "CatalogSinkRecreationUnsupported",
      );
      const liveSink = yield* pipelines.getSink({
        accountId,
        sinkId: deployed.sink.sinkId,
      });
      expect(liveSink.id).toEqual(deployed.sink.sinkId);

      // The rolling policy is updated in place, keeping the table and pipeline.
      const rolled = yield* stack.deploy(lakehouse(passthrough, { sinkRollingInterval: 600 }));
      expect(rolled.sink.sinkId).toEqual(deployed.sink.sinkId);
      const rolledSink = yield* pipelines.getSink({ accountId, sinkId: deployed.sink.sinkId });
      expect(rolledSink.config?.rollingPolicy?.intervalSeconds).toEqual(600);

      const live = yield* getPipeline(accountId, deployed.pipeline.pipelineId);
      expect(live.id).toEqual(deployed.pipeline.pipelineId);
      expect(live.outdated).toBe(false);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:pipelines",
      "provider:cloudflare:r2",
      "live",
    ],
    timeout: 240_000,
  },
);
