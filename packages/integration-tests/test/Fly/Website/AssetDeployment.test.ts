import * as Fly from "@alchemy.run/fly";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { fromCredentials } from "@distilled.cloud/aws/Credentials";
import * as AwsEndpoint from "@distilled.cloud/aws/Endpoint";
import type { RegionName } from "@distilled.cloud/aws/Region";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { flyApi } from "../limit.ts";

const { test } = Test.make({ limit: flyApi, providers: Fly.providers() });

test.provider(
  "prunes stale keys under the prefix, then empties the prefix on delete, each with one DeleteObjects request",
  (stack) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fixture = (version: "v1" | "v2") =>
        path.resolve(import.meta.dirname, `../../AWS/Website/fixtures/asset-deployment-${version}`);
      const requests: string[] = [];
      const fetch = (
        input: Parameters<typeof globalThis.fetch>[0],
        init?: Parameters<typeof globalThis.fetch>[1],
      ): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const method = (
          init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
        requests.push(`${method} ${url.pathname}${url.search}`);
        return globalThis.fetch(input, init);
      };
      const recordingFetch = Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
      );

      yield* stack.destroy();

      const deploy = (version: "v1" | "v2" | undefined) =>
        stack
          .deploy(
            Effect.gen(function* () {
              const bucket = yield* Fly.Bucket("Assets");
              if (version !== undefined) {
                yield* Fly.Website.AssetDeployment("Files", {
                  bucket,
                  sourcePath: fixture(version),
                  prefix: "site",
                });
              }
              return bucket;
            }),
          )
          .pipe(recordingFetch);

      const bucket = yield* deploy("v1");
      const tigris = Layer.mergeAll(
        fromCredentials(
          { accessKeyId: bucket.accessKeyId!, secretAccessKey: bucket.secretAccessKey! },
          (bucket.region ? Redacted.value(bucket.region) : "auto") as RegionName,
        ),
        AwsEndpoint.of(Redacted.value(bucket.endpoint!)),
        FetchHttpClient.layer,
      );
      const bucketName = Redacted.value(bucket.bucketName!);
      const assertKeys = (expected: string[]) =>
        s3.listObjectsV2({ Bucket: bucketName }).pipe(
          Effect.map((listed) =>
            (listed.Contents ?? []).flatMap(({ Key }) => (Key === undefined ? [] : [Key])).sort(),
          ),
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (keys) => keys.join("\n") === expected.join("\n"),
            times: 10,
          }),
          Effect.map((keys) => expect(keys).toEqual(expected)),
        );
      const deletesDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const startIndex = requests.length;
          yield* effect;
          return requests
            .slice(startIndex)
            .filter(
              (request) =>
                request.startsWith(`DELETE /${bucketName}/`) ||
                request === `POST /${bucketName}?delete`,
            );
        });

      yield* s3
        .putObject({ Bucket: bucketName, Key: "outside.txt", Body: "outside" })
        .pipe(Effect.provide(tigris));
      yield* Effect.gen(function* () {
        yield* assertKeys([
          "outside.txt",
          "site/about.html",
          "site/index.html",
          "site/robots.txt",
        ]).pipe(Effect.provide(tigris));

        expect(yield* deletesDuring(deploy("v2"))).toEqual([`POST /${bucketName}?delete`]);
        yield* assertKeys([
          "outside.txt",
          "site/extra.css",
          "site/index.html",
          "site/robots.txt",
        ]).pipe(Effect.provide(tigris));

        expect(yield* deletesDuring(deploy(undefined))).toEqual([`POST /${bucketName}?delete`]);
        yield* assertKeys(["outside.txt"]).pipe(Effect.provide(tigris));
      }).pipe(
        Effect.ensuring(
          s3
            .deleteObject({ Bucket: bucketName, Key: "outside.txt" })
            .pipe(Effect.provide(tigris), Effect.ignore),
        ),
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:fly", "provider:fly:website", "live"], timeout: 120_000 },
);

test.provider(
  "detects in-place file edits via diff and purges old prefix keys when prefix changes",
  (stack) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-fly-asset-edit-" });
      yield* fs.writeFileString(path.join(dir, "a.txt"), "v1");

      yield* stack.destroy();

      const program = (prefix: string) =>
        Effect.gen(function* () {
          const bucket = yield* Fly.Bucket("Assets");
          const files = yield* Fly.Website.AssetDeployment("Files", {
            bucket,
            sourcePath: dir,
            prefix,
          });
          return { bucket, files };
        });

      const first = yield* stack.deploy(program("v1"));
      const tigris = Layer.mergeAll(
        fromCredentials(
          {
            accessKeyId: first.bucket.accessKeyId!,
            secretAccessKey: first.bucket.secretAccessKey!,
          },
          (first.bucket.region ? Redacted.value(first.bucket.region) : "auto") as RegionName,
        ),
        AwsEndpoint.of(Redacted.value(first.bucket.endpoint!)),
        FetchHttpClient.layer,
      );
      const bucketName = Redacted.value(first.bucket.bucketName!);

      const assertKeys = (expected: string[]) =>
        s3.listObjectsV2({ Bucket: bucketName }).pipe(
          Effect.map((listed) =>
            (listed.Contents ?? []).flatMap(({ Key }) => (Key === undefined ? [] : [Key])).sort(),
          ),
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (keys) => keys.join("\n") === expected.join("\n"),
            times: 10,
          }),
          Effect.map((keys) => expect(keys).toEqual(expected)),
        );

      const getText = (key: string) =>
        s3
          .getObject({ Bucket: bucketName, Key: key })
          .pipe(Effect.flatMap((res) => Stream.mkString(Stream.decodeText(res.Body!))));

      const waitForText = (key: string, expected: string) =>
        getText(key).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("500 millis"),
            until: (text) => text === expected,
            times: 10,
          }),
        );

      yield* s3
        .putObject({ Bucket: bucketName, Key: "outside.txt", Body: "outside" })
        .pipe(Effect.provide(tigris));

      yield* Effect.gen(function* () {
        yield* assertKeys(["outside.txt", "v1/a.txt"]).pipe(Effect.provide(tigris));
        expect(yield* waitForText("v1/a.txt", "v1").pipe(Effect.provide(tigris))).toBe("v1");

        const unchangedPlan = yield* stack.plan(program("v1"));
        expect(unchangedPlan.resources.Files?.action).toBe("noop");

        // Edit in place in the same sourcePath directory.
        yield* fs.writeFileString(path.join(dir, "a.txt"), "v2");
        yield* fs.writeFileString(path.join(dir, "b.txt"), "new");

        const editPlan = yield* stack.plan(program("v1"));
        expect(editPlan.resources.Files?.action).toBe("update");

        const edited = yield* stack.deploy(program("v1"));
        expect(edited.files.version).not.toBe(first.files.version);
        yield* assertKeys(["outside.txt", "v1/a.txt", "v1/b.txt"]).pipe(Effect.provide(tigris));
        expect(yield* waitForText("v1/a.txt", "v2").pipe(Effect.provide(tigris))).toBe("v2");
        expect(yield* waitForText("v1/b.txt", "new").pipe(Effect.provide(tigris))).toBe("new");

        // Moving prefix purges all keys under the previous prefix while preserving outside keys.
        const moved = yield* stack.deploy(program("v2"));
        expect(moved.files.prefix).toBe("v2");
        yield* assertKeys(["outside.txt", "v2/a.txt", "v2/b.txt"]).pipe(Effect.provide(tigris));
        expect(yield* waitForText("v2/a.txt", "v2").pipe(Effect.provide(tigris))).toBe("v2");
        expect(yield* waitForText("v2/b.txt", "new").pipe(Effect.provide(tigris))).toBe("new");
      }).pipe(
        Effect.ensuring(
          s3
            .deleteObject({ Bucket: bucketName, Key: "outside.txt" })
            .pipe(Effect.provide(tigris), Effect.ignore),
        ),
      );

      yield* stack.destroy();
    }),
  { tags: ["provider:fly", "provider:fly:website", "live"], timeout: 120_000 },
);
