import * as AWS from "@alchemy.run/aws";
import type { PolicyStatement } from "@alchemy.run/aws/IAM/Policy";
import { Bucket } from "@alchemy.run/aws/S3";
import {
  AssetDeployment,
  type AssetFileOption,
  type AssetObjectsNotDeleted,
} from "@alchemy.run/aws/Website/AssetDeployment";
import { assert, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as s3 from "@distilled.cloud/aws/s3";
import type { DestroyError } from "alchemy/Apply";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { testName } from "../../names.ts";
import { driftOf, repairDrift, waitForDrift } from "../drift.ts";

const { test } = Test.make({ providers: AWS.providers() });

test.provider(
  "list returns [] for the non-listable AssetDeployment",
  () =>
    Effect.gen(function* () {
      const provider = yield* Provider.findProvider(AssetDeployment);
      const all = yield* provider.list();
      expect(all).toEqual([]);
    }),
  { tags: ["provider:aws", "provider:aws:website", "live"] },
);

test.provider(
  "create, update, and delete a purged asset deployment",
  (stack) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const v1 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v1");
      const v2 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v2");

      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Bucket("AssetBucket", {
            forceDestroy: true,
          });
          const files = yield* AssetDeployment("WebsiteFiles", {
            bucket,
            sourcePath: v1,
            prefix: "site",
            purge: true,
          });
          return { bucket, files };
        }),
      );

      expect(deployed.files.bucketName).toBe(deployed.bucket.bucketName);
      expect(deployed.files.prefix).toBe("site");
      expect(deployed.files.fileCount).toBe(3);
      expect(deployed.files.files).toEqual(["about.html", "index.html", "robots.txt"]);

      yield* assertObjectKeys(deployed.bucket.bucketName, [
        "site/about.html",
        "site/index.html",
        "site/robots.txt",
      ]);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Bucket("AssetBucket", {
            forceDestroy: true,
          });
          const files = yield* AssetDeployment("WebsiteFiles", {
            bucket,
            sourcePath: v2,
            prefix: "site",
            purge: true,
          });
          return { bucket, files };
        }),
      );

      expect(updated.bucket.bucketName).toBe(deployed.bucket.bucketName);
      expect(updated.files.fileCount).toBe(3);
      expect(updated.files.files).toEqual(["extra.css", "index.html", "robots.txt"]);
      expect(updated.files.version).not.toBe(deployed.files.version);

      yield* assertObjectKeys(updated.bucket.bucketName, [
        "site/extra.css",
        "site/index.html",
        "site/robots.txt",
      ]);

      const bucketName = deployed.bucket.bucketName;
      yield* stack.destroy();
      yield* assertBucketDeleted(bucketName);
    }),
  {
    tags: ["provider:aws", "provider:aws:s3", "provider:aws:website", "live"],
    timeout: 120_000,
  },
);

const listObjectKeys = (bucketName: string) =>
  Effect.gen(function* () {
    const listed = yield* s3.listObjectsV2({ Bucket: bucketName });
    return (listed.Contents ?? [])
      .flatMap((object) => (object.Key !== undefined ? [object.Key] : []))
      .sort();
  });

const keysMatch = (got: string[], expected: string[]) =>
  got.length === expected.length && expected.every((key, index) => got[index] === key);

const assertObjectKeys = (bucketName: string, expected: string[]) =>
  Effect.gen(function* () {
    const keys = yield* listObjectKeys(bucketName).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("200 millis"),
        until: (got) => keysMatch(got, expected),
        times: 15,
      }),
    );
    expect(keys).toEqual(expected);
  });

class BucketStillExists extends Data.TaggedError("BucketStillExists") {}

const assertBucketDeleted = (bucketName: string) =>
  s3.headBucket({ Bucket: bucketName }).pipe(
    Effect.flatMap(() => Effect.fail(new BucketStillExists())),
    Effect.retry({
      while: (e) => e._tag === "BucketStillExists",
      schedule: Schedule.max([Schedule.exponential(100), Schedule.recurs(10)]),
    }),
    Effect.catchTag("NotFound", () => Effect.void),
  );

// #2688: `read` must observe the uploaded objects, or an edited or deleted
// file reads as `unchanged`.
test.provider(
  "drift detects and repairs edited, deleted and stray objects",
  (stack) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const v1 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v1");

      yield* stack.destroy();

      const { bucket } = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Bucket("DriftAssetBucket", { forceDestroy: true });
          const files = yield* AssetDeployment("DriftFiles", {
            bucket,
            sourcePath: v1,
            prefix: "site",
            purge: true,
          });
          return { bucket, files };
        }),
      );
      expect((yield* driftOf(stack, "DriftFiles"))?.action).toBe("unchanged");

      yield* s3.putObject({
        Bucket: bucket.bucketName,
        Key: "site/index.html",
        Body: "<h1>out of band</h1>",
      });
      yield* s3.deleteObject({ Bucket: bucket.bucketName, Key: "site/robots.txt" });
      yield* s3.putObject({ Bucket: bucket.bucketName, Key: "site/stray.txt", Body: "stray" });

      const drifted = yield* waitForDrift(stack, "DriftFiles", "drifted");
      expect(drifted?.attr?.objectHashes?.["robots.txt"]).toBeUndefined();
      expect(drifted?.attr?.strayKeys).toEqual(["site/stray.txt"]);

      yield* repairDrift(stack);
      expect((yield* driftOf(stack, "DriftFiles"))?.action).toBe("unchanged");
      yield* assertObjectKeys(bucket.bucketName, [
        "site/about.html",
        "site/index.html",
        "site/robots.txt",
      ]);

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:s3", "provider:aws:website", "live"], timeout: 180_000 },
);

// #2994: a file whose body is unchanged must still be uploaded again when
// its `fileOptions` change, or the old headers are served forever.
test.provider(
  "changing fileOptions updates the headers of unchanged files",
  (stack) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const v1 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v1");
      const deploy = (fileOptions?: AssetFileOption[]) =>
        stack.deploy(
          Effect.gen(function* () {
            const bucket = yield* Bucket("MetadataAssetBucket", { forceDestroy: true });
            const files = yield* AssetDeployment("MetadataFiles", {
              bucket,
              sourcePath: v1,
              prefix: "site",
              fileOptions,
            });
            return { bucket, files };
          }),
        );

      yield* stack.destroy();

      const first = yield* deploy();
      const bucketName = first.bucket.bucketName;
      const head = (file: string) => s3.headObject({ Bucket: bucketName, Key: `site/${file}` });

      const robots = yield* head("robots.txt");
      const index = yield* head("index.html");
      expect(robots.CacheControl).toBe("max-age=31536000,public,immutable");
      expect(robots.ContentType).toBe("text/plain; charset=utf-8");

      const cacheControl = "max-age=0,public,must-revalidate";
      const recached = yield* deploy([{ files: "robots.txt", cacheControl }]);
      expect(recached.files.version).not.toBe(first.files.version);
      expect((yield* head("robots.txt")).CacheControl).toBe(cacheControl);

      const retyped = yield* deploy([
        { files: "robots.txt", cacheControl },
        { files: "about.html", contentType: "text/plain" },
      ]);
      expect(retyped.files.version).not.toBe(recached.files.version);
      expect((yield* head("about.html")).ContentType).toBe("text/plain");
      expect((yield* head("robots.txt")).CacheControl).toBe(cacheControl);

      // A file no rule touched was never uploaded again.
      expect((yield* head("index.html")).LastModified).toEqual(index.LastModified);

      // Removing the rules puts the defaults back.
      yield* deploy();
      expect((yield* head("robots.txt")).CacheControl).toBe(robots.CacheControl);
      expect((yield* head("about.html")).ContentType).toBe("text/html; charset=utf-8");
      expect((yield* head("index.html")).LastModified).toEqual(index.LastModified);

      yield* stack.destroy();
      yield* assertBucketDeleted(bucketName);
    }),
  { tags: ["provider:aws", "provider:aws:s3", "provider:aws:website", "live"], timeout: 180_000 },
);

// #2968: a `*` in a `fileOptions` glob reached the RegExp unescaped, so
// `**` failed the deploy with "Nothing to repeat".
test.provider(
  "fileOptions globs pick each object's Cache-Control and Content-Type",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-asset-file-options-" });
      const sources = [
        "index.html",
        "docs/guide.html",
        "admin/index.html",
        "app.js",
        "assets/app.js",
        "data.json",
        "assets/data.json",
        "file1.txt",
        "file12.txt",
        "notes(v1).txt",
      ];
      yield* Effect.forEach(sources, (file) =>
        fs
          .makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), file))),
      );

      yield* stack.destroy();

      const { bucket } = yield* stack.deploy(
        Effect.gen(function* () {
          const bucket = yield* Bucket("FileOptionsBucket", { forceDestroy: true });
          const files = yield* AssetDeployment("FileOptionsFiles", {
            bucket,
            sourcePath: root,
            purge: true,
            fileOptions: [
              // `**` matches every file, at any depth.
              { files: "**", cacheControl: "max-age=60" },
              // `**/` also matches no directory at all, so a root file counts.
              { files: "**/*.html", ignore: "admin/**", cacheControl: "max-age=0" },
              // `*` stays inside one path segment.
              { files: "*.js", cacheControl: "max-age=120" },
              {
                files: "**/*.json",
                contentType: "application/x-data",
                cacheControl: "max-age=300",
              },
              // `?` is exactly one character; other regex characters are literal.
              { files: ["file?.txt", "notes(v1).txt"], cacheControl: "max-age=600" },
            ],
          });
          return { bucket, files };
        }),
      );

      const observed = yield* Effect.forEach(
        sources,
        (file) =>
          s3
            .headObject({ Bucket: bucket.bucketName, Key: file })
            .pipe(Effect.map((head) => [file, [head.CacheControl, head.ContentType]] as const)),
        { concurrency: "unbounded" },
      );
      expect(Object.fromEntries(observed)).toEqual({
        "index.html": ["max-age=0", "text/html; charset=utf-8"],
        "docs/guide.html": ["max-age=0", "text/html; charset=utf-8"],
        "admin/index.html": ["max-age=60", "text/html; charset=utf-8"],
        "app.js": ["max-age=120", "application/javascript; charset=utf-8"],
        "assets/app.js": ["max-age=60", "application/javascript; charset=utf-8"],
        "data.json": ["max-age=300", "application/x-data"],
        "assets/data.json": ["max-age=300", "application/x-data"],
        "file1.txt": ["max-age=600", "text/plain; charset=utf-8"],
        "file12.txt": ["max-age=60", "text/plain; charset=utf-8"],
        "notes(v1).txt": ["max-age=600", "text/plain; charset=utf-8"],
      });

      yield* stack.destroy();
      yield* assertBucketDeleted(bucket.bucketName);
    }),
  { tags: ["provider:aws", "provider:aws:s3", "provider:aws:website", "live"], timeout: 120_000 },
);

// A key the Deny statements also cover, deleted out of band to observe when
// a deployed bucket policy takes effect. Each policy gets its own probe, so a
// refused probe proves that version of the policy is live.
const probeKey = (name: string) => `__policy-probe__/${name}`;

const waitForDeleteDenied = (bucketName: string, probe: string) =>
  s3
    .deleteObjects({
      Bucket: bucketName,
      Delete: { Objects: [{ Key: probe }], Quiet: true },
    })
    .pipe(
      Effect.map(({ Errors = [] }) => Errors.some((error) => error.Code === "AccessDenied")),
      Effect.repeat({ until: Boolean, schedule: Schedule.spaced("500 millis"), times: 20 }),
      Effect.map((denied) => expect(denied).toBe(true)),
    );

const denyDelete = (bucketName: string, keys: string[]): PolicyStatement[] => [
  {
    Sid: "DenyDeleteObject",
    Effect: "Deny",
    Principal: "*",
    Action: ["s3:DeleteObject"],
    Resource: keys.map((key) => `arn:aws:s3:::${bucketName}/${key}`),
  },
];

const expectRefusedKey = (error: { _tag: string }, bucketName: string, key: string): void => {
  assert(error._tag === "AssetObjectsNotDeleted");
  const refused = error as AssetObjectsNotDeleted;
  expect(refused.bucketName).toBe(bucketName);
  expect(refused.refused.map(({ Key, Code }) => ({ Key, Code }))).toEqual([
    { Key: key, Code: "AccessDenied" },
  ]);
  expect(refused.message).toContain(key);
};

// S3 answers a batch DeleteObjects with HTTP 200 and lists the keys it refused
// in `Errors`; a purge or destroy must fail on them instead of leaving stale
// files live. The bucket's own policy denies the delete.
test.provider(
  "fails when S3 refuses to delete keys during purge or destroy",
  (stack) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const v1 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v1");
      const v2 = path.join(import.meta.dirname, "fixtures", "asset-deployment-v2");
      const bucketName = testName("alchemy-test-asset-refused-delete");

      yield* stack.destroy();

      const deploy = (props: { deny?: string[]; sourcePath?: string }) =>
        stack.deploy(
          Effect.gen(function* () {
            const bucket = yield* Bucket("RefusedDeleteBucket", {
              bucketName,
              forceDestroy: true,
              policy: props.deny ? denyDelete(bucketName, props.deny) : undefined,
            });
            if (props.sourcePath !== undefined) {
              yield* AssetDeployment("RefusedDeleteFiles", {
                bucket,
                sourcePath: props.sourcePath,
                prefix: "site",
                purge: true,
              });
            }
            return { bucket };
          }),
        );
      // A policy change reaches every S3 endpoint a few seconds after the
      // deploy, so a deploy that only works once the old Deny is gone retries.
      const deployOnceLive = (props: { deny?: string[]; sourcePath?: string }) =>
        deploy(props).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));

      yield* Effect.gen(function* () {
        // Purge on update: v2 drops about.html, which the policy protects.
        const aboutProbe = probeKey("about");
        yield* deploy({ deny: ["site/about.html", aboutProbe], sourcePath: v1 });
        yield* waitForDeleteDenied(bucketName, aboutProbe);

        const updateError = yield* Effect.flip(
          deploy({ deny: ["site/about.html", aboutProbe], sourcePath: v2 }),
        );
        expectRefusedKey(updateError, bucketName, "site/about.html");
        yield* assertObjectKeys(bucketName, [
          "site/about.html",
          "site/extra.css",
          "site/index.html",
          "site/robots.txt",
        ]);

        // Protect index.html instead; the purge of about.html now goes through.
        const indexProbe = probeKey("index");
        yield* deployOnceLive({ deny: ["site/index.html", indexProbe], sourcePath: v2 });
        yield* waitForDeleteDenied(bucketName, indexProbe);
        yield* assertObjectKeys(bucketName, [
          "site/extra.css",
          "site/index.html",
          "site/robots.txt",
        ]);

        // Purge on destroy: removing the deployment empties its prefix.
        const deleteError = yield* Effect.flip(deploy({ deny: ["site/index.html", indexProbe] }));
        assert(deleteError._tag === "DestroyError");
        const failures = (deleteError as DestroyError).failures;
        expect(failures.map((f) => [f.logicalId, f.resourceType])).toEqual([
          ["RefusedDeleteFiles", "AWS.Website.AssetDeployment"],
        ]);
        const cause = Cause.findError(failures[0]!.cause);
        assert(Result.isSuccess(cause));
        expectRefusedKey(cause.success as { _tag: string }, bucketName, "site/index.html");
        yield* assertObjectKeys(bucketName, ["site/index.html"]);

        yield* deployOnceLive({});
        yield* assertObjectKeys(bucketName, []);
      }).pipe(
        // A failed run leaves the Deny behind, which would block the next
        // run's opening destroy from emptying the bucket.
        Effect.ensuring(s3.deleteBucketPolicy({ Bucket: bucketName }).pipe(Effect.ignore)),
      );

      yield* stack.destroy();
      yield* assertBucketDeleted(bucketName);
    }),
  { tags: ["provider:aws", "provider:aws:s3", "provider:aws:website", "live"], timeout: 240_000 },
);
