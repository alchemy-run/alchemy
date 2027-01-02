import crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as user from "@distilled.cloud/cloudflare/user";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// The scoped API token the test harness mints propagates eventually-
// consistently across Cloudflare's edge — ride out 403 blips
// (`Forbidden`, declared in the distilled error unions) on the test's
// own out-of-band verification calls.
const forbiddenBlips = {
  while: (e: { _tag: string }) => e._tag === "Forbidden",
  schedule: Schedule.exponential("500 millis"),
  times: 8,
} as const;

// The same blip can hit engine-side calls mid-deploy. Reconcile is
// idempotent (observe→ensure→sync), so retrying the whole deploy is safe.
const retryAuthBlip = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
  eff.pipe(
    Effect.retry({
      while: (e) => String(e).includes("Unable to authenticate request"),
      schedule: Schedule.exponential("1 second"),
      times: 5,
    }),
  );

// R2 S3-compatible credentials are derived from the active API token:
// the access key id is the token id and the secret is the SHA-256 hex
// digest of the token value.
const r2Credentials = Effect.gen(function* () {
  const creds = yield* yield* CloudflareEnvironment;
  if (creds.type !== "apiToken") {
    return yield* Effect.die(
      new Error(
        "Pipelines sink test requires an apiToken profile (R2 S3 credentials are derived from the token)",
      ),
    );
  }
  const token = Redacted.value(creds.apiToken);
  // Account-owned tokens verify against the account route.
  const verified = token.startsWith("cfat_")
    ? yield* retryAuthBlip(accounts.verifyToken({ accountId: creds.accountId }))
    : yield* retryAuthBlip(user.verifyToken({}));
  const secretAccessKey = yield* Effect.sync(() =>
    crypto.createHash("sha256").update(token).digest("hex"),
  );
  return {
    accessKeyId: Redacted.make(verified.id),
    secretAccessKey: Redacted.make(secretAccessKey),
  };
});

// Physical names are account-wide. Include the file-scoped scratch stack
// identity so different tests sharing one stage never claim each other's
// streams, sinks or pipelines.
const namedTestResource = (prefix: string, stack: Test.ScratchStack) =>
  Effect.sync(
    () =>
      `${prefix}_${crypto
        .createHash("sha256")
        .update(stack.name)
        .update("\0")
        .update(stack.stage)
        .digest("hex")
        .slice(0, 16)}`,
  );

const getStream = (accountId: string, streamId: string) =>
  pipelines.getStream({ accountId, streamId }).pipe(Effect.retry(forbiddenBlips));

const getSink = (accountId: string, sinkId: string) =>
  pipelines.getSink({ accountId, sinkId }).pipe(Effect.retry(forbiddenBlips));

const getPipeline = (accountId: string, pipelineId: string) =>
  pipelines.getPipeline({ accountId, pipelineId }).pipe(Effect.retry(forbiddenBlips));

const expectStreamGone = (accountId: string, streamId: string) =>
  getStream(accountId, streamId).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "StreamNotDeleted" } as const)),
    Effect.catchTag("StreamNotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "StreamNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

const expectSinkGone = (accountId: string, sinkId: string) =>
  getSink(accountId, sinkId).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "SinkNotDeleted" } as const)),
    Effect.catchTag("SinkNotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "SinkNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

const expectPipelineGone = (accountId: string, pipelineId: string) =>
  getPipeline(accountId, pipelineId).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "PipelineNotDeleted" } as const)),
    Effect.catchTag("PipelineNotExists", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "PipelineNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

test.provider(
  "stream: create with defaults, patch http in place, replace on schema change",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;

      yield* stack.destroy();

      // Create — engine-generated name, default http/workerBinding. The
      // secure default is no public HTTP endpoint.
      const initial = yield* retryAuthBlip(stack.deploy(Cloudflare.Pipelines.Stream("Stream", {})));

      expect(initial.streamId).toBeTruthy();
      expect(initial.accountId).toEqual(accountId);
      expect(initial.httpEnabled).toEqual(false);
      expect(initial.workerBindingEnabled).toEqual(true);

      const live = yield* getStream(accountId, initial.streamId);
      expect(live.id).toEqual(initial.streamId);
      expect(live.name).toEqual(initial.name);
      expect(live.http.enabled).toEqual(false);

      // Patch http in place — same streamId.
      const updated = yield* retryAuthBlip(
        stack.deploy(
          Cloudflare.Pipelines.Stream("Stream", {
            http: {
              enabled: true,
              authentication: true,
              cors: { origins: ["https://example.com"] },
            },
          }),
        ),
      );

      expect(updated.streamId).toEqual(initial.streamId);
      expect(updated.httpEnabled).toEqual(true);
      expect(updated.endpoint).toBeTruthy();
      expect(updated.httpAuthentication).toEqual(true);
      expect(updated.corsOrigins).toEqual(["https://example.com"]);

      const liveUpdated = yield* getStream(accountId, updated.streamId);
      expect(liveUpdated.http.authentication).toEqual(true);
      expect(liveUpdated.http.cors?.origins).toEqual(["https://example.com"]);

      // The schema is immutable — declaring one triggers a replacement.
      const nextStream = Cloudflare.Pipelines.Stream("Stream", {
        schema: {
          fields: [
            { type: "string", name: "url", required: true },
            { type: "timestamp", name: "ts", unit: "millisecond" },
          ],
        },
      });
      const planned = yield* retryAuthBlip(stack.plan(nextStream));
      expect(planned.resources.Stream).toMatchObject({ action: "replace", deleteFirst: false });
      const replaced = yield* retryAuthBlip(stack.deploy(nextStream));

      expect(replaced.streamId).not.toEqual(initial.streamId);
      yield* expectStreamGone(accountId, initial.streamId);

      yield* stack.destroy();
      yield* expectStreamGone(accountId, replaced.streamId);

      // Destroy again — delete must be idempotent.
      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:pipelines", "live"],
    timeout: 300_000,
  },
);

test.provider(
  "stream: replacing a schema keeps an explicitly named stream alive",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const name = yield* namedTestResource("named_stream", stack);

      yield* stack.destroy();

      const initial = yield* retryAuthBlip(
        stack.deploy(
          Cloudflare.Pipelines.Stream("NamedStream", {
            name,
            schema: { fields: [{ type: "string", name: "url", required: true }] },
          }),
        ),
      );

      const changed = Cloudflare.Pipelines.Stream("NamedStream", {
        name,
        schema: {
          fields: [
            { type: "string", name: "url", required: true },
            { type: "string", name: "path" },
          ],
        },
      });
      const planned = yield* retryAuthBlip(stack.plan(changed));
      expect(planned.resources.NamedStream).toMatchObject({
        action: "replace",
        deleteFirst: true,
      });
      const replaced = yield* retryAuthBlip(stack.deploy(changed));

      expect(replaced.name).toEqual(name);
      expect(replaced.streamId).not.toEqual(initial.streamId);
      const live = yield* getStream(accountId, replaced.streamId);
      expect(live.name).toEqual(name);
      expect(live.schema?.fields?.some((field) => field.name === "path")).toBe(true);
      yield* expectStreamGone(accountId, initial.streamId);

      const noop = yield* retryAuthBlip(stack.deploy(changed));
      expect(noop.streamId).toEqual(replaced.streamId);

      yield* stack.destroy();
      yield* expectStreamGone(accountId, replaced.streamId);
    }).pipe(logLevel),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:pipelines", "live"],
    timeout: 300_000,
  },
);

test.provider(
  "sink: a rolling policy change updates in place; a path change keeps a named R2 sink alive",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const creds = yield* r2Credentials;
      const name = yield* namedTestResource("named_sink", stack);

      const desired = (
        rollingPolicy: Cloudflare.Pipelines.SinkRollingPolicy,
        path = "named-sink",
      ) =>
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("NamedSinkBucket", {
            forceDestroy: true,
          });
          return yield* Cloudflare.Pipelines.Sink("NamedSink", {
            name,
            type: "r2",
            config: {
              bucket,
              credentials: creds,
              path,
              rollingPolicy,
            },
          });
        });

      yield* stack.destroy();

      const initial = yield* retryAuthBlip(
        stack.deploy(desired({ intervalSeconds: 10, inactivitySeconds: 15 })),
      );

      // Dropping `inactivitySeconds` clears it, rather than leaving the old value.
      const rolled = desired({ intervalSeconds: 20 });
      const rolledPlan = yield* retryAuthBlip(stack.plan(rolled));
      expect(rolledPlan.resources.NamedSink!.action).toEqual("update");
      const updated = yield* retryAuthBlip(stack.deploy(rolled));
      expect(updated.sinkId).toEqual(initial.sinkId);
      const liveUpdated = yield* getSink(accountId, initial.sinkId);
      expect(liveUpdated.config?.rollingPolicy?.intervalSeconds).toEqual(20);
      expect(liveUpdated.config?.rollingPolicy?.inactivitySeconds ?? undefined).toBeUndefined();

      const moved = desired({ intervalSeconds: 20 }, "moved");
      const planned = yield* retryAuthBlip(stack.plan(moved));
      expect(planned.resources.NamedSink).toMatchObject({
        action: "replace",
        deleteFirst: true,
      });
      const replaced = yield* retryAuthBlip(stack.deploy(moved));

      expect(replaced.name).toEqual(name);
      expect(replaced.sinkId).not.toEqual(initial.sinkId);
      const live = yield* getSink(accountId, replaced.sinkId);
      expect(live.name).toEqual(name);
      expect(replaced.path).toEqual("moved");
      yield* expectSinkGone(accountId, initial.sinkId);

      const noop = yield* retryAuthBlip(stack.deploy(moved));
      expect(noop.sinkId).toEqual(replaced.sinkId);

      yield* stack.destroy();
      yield* expectSinkGone(accountId, replaced.sinkId);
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

interface EtlOpts {
  path?: string;
  where?: string;
  pipelineName?: string;
  intervalSeconds?: number;
}

// One program deploying the whole Pipelines topology: an R2 destination
// bucket, the sink writing to it, an ingest stream, and the SQL pipeline
// connecting them. The pipeline SQL interpolates the stream/sink names so
// the engine orders pipeline-after-stream/sink on deploy (and the reverse
// on destroy).
const etl = (
  creds: {
    accessKeyId: Redacted.Redacted<string>;
    secretAccessKey: Redacted.Redacted<string>;
  },
  opts: EtlOpts = {},
) =>
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.Bucket("SinkBucket", {
      forceDestroy: true,
    });
    const stream = yield* Cloudflare.Pipelines.Stream("Stream", {});
    const sink = yield* Cloudflare.Pipelines.Sink("Sink", {
      type: "r2",
      config: {
        bucket: bucket.bucketName,
        credentials: creds,
        path: opts.path,
        rollingPolicy: { intervalSeconds: opts.intervalSeconds ?? 10 },
      },
    });
    const pipeline = yield* Cloudflare.Pipelines.Pipeline("Etl", {
      name: opts.pipelineName,
      sql: Output.interpolate`INSERT INTO ${sink.name} SELECT * FROM ${stream.name}${opts.where ? ` WHERE ${opts.where}` : ""}`,
    });
    return { bucket, stream, sink, pipeline };
  });

test.provider(
  "pipeline: changing SQL preserves an explicitly named replacement",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const creds = yield* r2Credentials;
      const name = yield* namedTestResource("named_pipeline", stack);

      yield* stack.destroy();

      const initial = yield* retryAuthBlip(stack.deploy(etl(creds, { pipelineName: name })));
      const planned = yield* retryAuthBlip(
        stack.plan(etl(creds, { pipelineName: name, where: "1 = 1" })),
      );
      expect(planned.resources.Etl).toMatchObject({ action: "replace", deleteFirst: true });
      const replaced = yield* retryAuthBlip(
        stack.deploy(etl(creds, { pipelineName: name, where: "1 = 1" })),
      );

      expect(replaced.pipeline.name).toEqual(name);
      expect(replaced.pipeline.pipelineId).not.toEqual(initial.pipeline.pipelineId);
      const live = yield* getPipeline(accountId, replaced.pipeline.pipelineId);
      expect(live.name).toEqual(name);
      expect(live.sql).toContain("WHERE 1 = 1");
      yield* expectPipelineGone(accountId, initial.pipeline.pipelineId);

      const noop = yield* retryAuthBlip(
        stack.deploy(etl(creds, { pipelineName: name, where: "1 = 1" })),
      );
      expect(noop.pipeline.pipelineId).toEqual(replaced.pipeline.pipelineId);

      yield* stack.destroy();
      yield* expectPipelineGone(accountId, replaced.pipeline.pipelineId);
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:pipelines",
      "provider:cloudflare:r2",
      "live",
    ],
    timeout: 600_000,
  },
);

test.provider(
  "a sink is updated in place beneath a running pipeline",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const creds = yield* r2Credentials;

      yield* stack.destroy();

      const initial = yield* retryAuthBlip(stack.deploy(etl(creds, { intervalSeconds: 10 })));
      const updated = yield* retryAuthBlip(stack.deploy(etl(creds, { intervalSeconds: 20 })));
      expect(updated.sink.sinkId).toEqual(initial.sink.sinkId);
      expect(updated.pipeline.pipelineId).toEqual(initial.pipeline.pipelineId);

      const sink = yield* getSink(accountId, initial.sink.sinkId);
      expect(sink.config?.rollingPolicy?.intervalSeconds).toEqual(20);
      expect(sink.version).toBeGreaterThan(1);

      // The pipeline runs the new version instead of the one it started with.
      const live = yield* getPipeline(accountId, initial.pipeline.pipelineId);
      expect(live.outdated).toBe(false);
      expect(live.tables.find((table) => table.id === sink.id)?.version).toEqual(sink.version);

      yield* stack.destroy();
      yield* expectPipelineGone(accountId, initial.pipeline.pipelineId);
      yield* expectSinkGone(accountId, initial.sink.sinkId);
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

test.provider(
  "end-to-end: stream → sql pipeline → r2 sink, replacement on sink change",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const creds = yield* r2Credentials;

      yield* stack.destroy();

      const initial = yield* retryAuthBlip(stack.deploy(etl(creds)));

      expect(initial.sink.sinkId).toBeTruthy();
      expect(initial.sink.type).toEqual("r2");
      expect(initial.sink.bucket).toEqual(initial.bucket.bucketName);
      expect(initial.pipeline.pipelineId).toBeTruthy();
      expect(initial.pipeline.sql).toContain(
        `INSERT INTO ${initial.sink.name} SELECT * FROM ${initial.stream.name}`,
      );

      const liveSink = yield* getSink(accountId, initial.sink.sinkId);
      expect(liveSink.name).toEqual(initial.sink.name);
      expect(liveSink.config?.bucket).toEqual(initial.bucket.bucketName);

      const livePipeline = yield* getPipeline(accountId, initial.pipeline.pipelineId);
      expect(livePipeline.name).toEqual(initial.pipeline.name);
      expect(livePipeline.sql).toEqual(initial.pipeline.sql);
      expect(livePipeline.status).toBeTruthy();

      // Redeploying identical props is a no-op.
      const noop = yield* retryAuthBlip(stack.deploy(etl(creds)));
      expect(noop.sink.sinkId).toEqual(initial.sink.sinkId);
      expect(noop.pipeline.pipelineId).toEqual(initial.pipeline.pipelineId);
      expect(noop.stream.streamId).toEqual(initial.stream.streamId);

      // A sink's path can't be updated — changing it replaces the sink,
      // and the pipeline's SQL change replaces the pipeline with it. The
      // stream is untouched.
      const replaced = yield* retryAuthBlip(
        stack.deploy(etl(creds, { path: "ingest", where: "1 = 1" })),
      );

      expect(replaced.sink.sinkId).not.toEqual(initial.sink.sinkId);
      expect(replaced.sink.path).toEqual("ingest");
      expect(replaced.pipeline.pipelineId).not.toEqual(initial.pipeline.pipelineId);
      expect(replaced.pipeline.sql).toContain("WHERE 1 = 1");
      expect(replaced.stream.streamId).toEqual(initial.stream.streamId);

      // The old sink and pipeline were deleted as part of the replacement.
      yield* expectPipelineGone(accountId, initial.pipeline.pipelineId);
      yield* expectSinkGone(accountId, initial.sink.sinkId);

      // Destroy tears down pipeline → sink/stream → bucket in dependency
      // order.
      yield* stack.destroy();

      yield* expectPipelineGone(accountId, replaced.pipeline.pipelineId);
      yield* expectSinkGone(accountId, replaced.sink.sinkId);
      yield* expectStreamGone(accountId, replaced.stream.streamId);

      // Destroy again — deletes must be idempotent.
      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:pipelines",
      "provider:cloudflare:r2",
      "live",
    ],
    timeout: 600_000,
  },
);
