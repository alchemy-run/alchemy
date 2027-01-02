import crypto from "node:crypto";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { apiToken, r2Credentials } from "./fixtures/pipelines-shared.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const getSink = (accountId: string, sinkId: string) => pipelines.getSink({ accountId, sinkId });

const expectSinkGone = (accountId: string, sinkId: string) =>
  getSink(accountId, sinkId).pipe(
    Effect.flatMap(() => Effect.fail({ _tag: "SinkNotDeleted" } as const)),
    Effect.catchTag("SinkNotFound", () => Effect.void),
    Effect.retry({
      while: (e) => e._tag === "SinkNotDeleted",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(10)]),
    }),
  );

const tags = [
  "provider:cloudflare",
  "provider:cloudflare:pipelines",
  "provider:cloudflare:r2",
  "live",
];

/** A second token for a sink to rotate to. */
const rotatedToken = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  return yield* Cloudflare.ApiToken.AccountApiToken("RotatedToken", {
    policies: [
      {
        effect: "allow",
        permissionGroups: ["Workers R2 Storage Write", "Workers R2 Data Catalog Write"],
        resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
      },
    ],
  });
});

// Cloudflare checks new credentials against the bucket or catalog, and a
// token created seconds ago is not accepted everywhere yet.
const retryNewToken = <A, E, R>(deploy: Effect.Effect<A, E, R>) =>
  deploy.pipe(
    Effect.retry({
      while: (e) => String(e).includes("could not authenticate"),
      schedule: Schedule.spaced("5 seconds"),
      times: 8,
    }),
  );

test.provider(
  "r2 sink: credentials rotate in place and equivalent defaults are a no-op",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const credentials = yield* r2Credentials;
      yield* stack.destroy();

      const sink = (opts: { rotate?: boolean; explicitDefaults?: boolean; path?: string }) =>
        Effect.gen(function* () {
          const bucket = yield* Cloudflare.R2.Bucket("SinkBucket", { forceDestroy: true });
          const token = yield* rotatedToken;
          return yield* Cloudflare.Basin.Sink("Sink", {
            type: "r2",
            format: opts.explicitDefaults ? { type: "json" } : undefined,
            config: {
              bucket: bucket.bucketName,
              credentials: opts.rotate
                ? {
                    accessKeyId: token.tokenId.pipe(Output.map(Redacted.make)),
                    secretAccessKey: token.value.pipe(
                      Output.map((value) =>
                        Redacted.make(
                          crypto.createHash("sha256").update(Redacted.value(value)).digest("hex"),
                        ),
                      ),
                    ),
                  }
                : credentials,
              path: opts.path,
              rollingPolicy: opts.explicitDefaults ? { intervalSeconds: 300 } : undefined,
            },
          });
        });

      const initial = yield* stack.deploy(sink({}));

      // Spelling out the defaults is equivalent.
      const defaultsPlan = yield* stack.plan(sink({ explicitDefaults: true }));
      expect(defaultsPlan.resources.Sink!.action).toEqual("noop");

      // A destination change still replaces.
      const pathPlan = yield* stack.plan(sink({ path: "moved" }));
      expect(pathPlan.resources.Sink!.action).toEqual("replace");

      const rotatePlan = yield* stack.plan(sink({ rotate: true }));
      expect(rotatePlan.resources.Sink!.action).toEqual("update");
      const after = yield* retryNewToken(stack.deploy(sink({ rotate: true })));
      expect(after.sinkId).toEqual(initial.sinkId);
      const live = yield* getSink(accountId, initial.sinkId);
      expect(live.version).toEqual(2);

      const settled = yield* stack.plan(sink({ rotate: true }));
      expect(settled.resources.Sink!.action).toEqual("noop");

      yield* stack.destroy();
      yield* expectSinkGone(accountId, initial.sinkId);
    }).pipe(logLevel),
  { tags, timeout: 240_000 },
);

test.provider(
  "catalog sink: equivalent forms are no-ops and the token rotates in place",
  (stack) =>
    Effect.gen(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const token = yield* apiToken;
      yield* stack.destroy();

      const lakehouse = Effect.gen(function* () {
        const bucket = yield* Cloudflare.R2.Bucket("LakeBucket", { forceDestroy: true });
        const catalog = yield* Cloudflare.Basin.Catalog("Catalog", {
          bucket,
        });
        const nextToken = yield* rotatedToken;
        return { bucket, catalog, nextToken };
      });

      // The catalog's attributes are all stable, so the old bucket-name
      // spelling does not wait for it — enable it in a first deploy.
      yield* stack.deploy(lakehouse);

      const initial = yield* stack.deploy(
        Effect.gen(function* () {
          // The old spelling.
          const { catalog } = yield* lakehouse;
          return yield* Cloudflare.Pipelines.Sink("Table", {
            type: "r2_data_catalog",
            config: {
              bucket: catalog.bucketName,
              namespace: "web",
              tableName: "page_views",
              token,
            },
          });
        }),
      );
      expect(initial.type).toEqual("r2_data_catalog");
      expect(initial.tableName).toEqual("page_views");
      const live = yield* getSink(accountId, initial.sinkId);
      expect(live.config?.bucket).toEqual(initial.bucket);

      const catalogForm = (opts: { rotate?: boolean } = {}) =>
        Effect.gen(function* () {
          const { catalog, nextToken } = yield* lakehouse;
          return yield* Cloudflare.Basin.Sink("Table", {
            type: "basin_catalog",
            catalog,
            table: { namespace: "web", name: "page_views" },
            token: opts.rotate ? nextToken.value : token,
          });
        });

      const plan = yield* stack.plan(catalogForm());
      expect(plan.resources.Table!.action).toEqual("noop");

      const switched = yield* stack.deploy(catalogForm());
      expect(switched.sinkId).toEqual(initial.sinkId);

      const rotatePlan = yield* stack.plan(catalogForm({ rotate: true }));
      expect(rotatePlan.resources.Table!.action).toEqual("update");
      const after = yield* retryNewToken(stack.deploy(catalogForm({ rotate: true })));
      expect(after.sinkId).toEqual(initial.sinkId);
      expect((yield* getSink(accountId, initial.sinkId)).version).toEqual(2);

      yield* stack.destroy();
      yield* expectSinkGone(accountId, initial.sinkId);
    }).pipe(logLevel),
  { tags, timeout: 240_000 },
);
