import { createHash } from "node:crypto";
import { Credentials, fromCredentials } from "@distilled.cloud/aws/Credentials";
import * as AwsEndpoint from "@distilled.cloud/aws/Endpoint";
import type { RegionName } from "@distilled.cloud/aws/Region";
import * as s3 from "@distilled.cloud/aws/s3";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { initialCwd } from "alchemy/Util/Node";
import { cacheControlOf, contentTypeOf } from "alchemy/Website/assets";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import type { Bucket } from "../Bucket.ts";
import { TigrisCredentialsMissing, TigrisObjectsNotDeleted } from "../Errors.ts";
import type { Providers } from "../Providers.ts";

const s3Concurrency = 16;

/**
 * Unwrap Tigris {@link Bucket} attrs for the S3 client. Credentials and
 * the endpoint are `Redacted<string>`; names are plain strings. This is
 * Fly Bucket plumbing, not website MIME — it stays here because this
 * resource is the only Website helper that speaks Tigris.
 */
const asPlain = (value: unknown): string | undefined => {
  if (typeof value === "string" && value.length > 0) return value;
  if (Redacted.isRedacted(value)) {
    const inner = Redacted.value(value);
    return typeof inner === "string" && inner.length > 0 ? inner : undefined;
  }
  return undefined;
};

export interface AssetDeploymentProps {
  /**
   * Destination Tigris bucket (a {@link Bucket} resource).
   */
  bucket: Bucket;
  /**
   * Local directory to upload (framework `clientDirectory`).
   */
  sourcePath: string;
  /**
   * Optional key prefix within the bucket.
   */
  prefix?: string;
  /**
   * Delete observed keys under the prefix that are not in this deploy, and
   * every key under it on destroy. Keys Tigris refuses to delete fail the
   * deploy or destroy with `Fly.TigrisObjectsNotDeleted`.
   * @default true
   */
  purge?: boolean;
}

export interface AssetDeployment extends Resource<
  "Fly.Website.AssetDeployment",
  AssetDeploymentProps,
  {
    bucketName: string;
    prefix: string;
    version: string;
    fileCount: number;
    files: string[];
    /**
     * MD5 of each uploaded file's object in Tigris, keyed by its path in
     * `files` (absent when the object is missing), as observed.
     */
    objectHashes?: Record<string, string>;
    /**
     * With `purge`, the keys under the prefix that are not part of the
     * deployment, as observed.
     */
    strayKeys?: string[];
  },
  never,
  Providers
> {}

/**
 * Upload a local directory into a public Tigris bucket for Fly Website
 * statics. HTML is never cached; everything else is immutable.
 *
 * @resource
 */
export const AssetDeployment = Resource<AssetDeployment>("Fly.Website.AssetDeployment");

const normalizePrefix = (prefix: string | undefined) =>
  prefix ? prefix.replace(/^\/+|\/+$/g, "") : "";

const scopeOf = (bucket: Bucket) =>
  Effect.gen(function* () {
    const bucketName = asPlain(bucket.bucketName) ?? asPlain(bucket.name);
    const accessKeyId = asPlain(bucket.accessKeyId);
    const secretAccessKey = asPlain(bucket.secretAccessKey);
    const endpoint = asPlain(bucket.endpoint);
    const region = (asPlain(bucket.region) ?? "auto") as RegionName;
    if (
      bucketName === undefined ||
      accessKeyId === undefined ||
      secretAccessKey === undefined ||
      endpoint === undefined
    ) {
      return yield* new TigrisCredentialsMissing({
        resourceName: bucketName ?? bucket.LogicalId,
      });
    }
    return { bucketName, accessKeyId, secretAccessKey, endpoint, region };
  });

const withTigris = <A, E>(
  scope: {
    accessKeyId: string;
    secretAccessKey: string;
    endpoint: string;
    region: RegionName;
  },
  operation: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
) =>
  operation.pipe(
    Effect.provide(
      Layer.mergeAll(
        fromCredentials(
          {
            accessKeyId: Redacted.make(scope.accessKeyId),
            secretAccessKey: Redacted.make(scope.secretAccessKey),
          },
          scope.region,
        ),
        AwsEndpoint.of(scope.endpoint),
        FetchHttpClient.layer,
      ),
    ),
  );

const walkFiles = Effect.fn(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(root))) return [] as string[];
  const names = yield* fs.readDirectory(root, { recursive: true });
  const files = yield* Effect.forEach(
    names,
    (name) =>
      Effect.gen(function* () {
        const full = path.join(root, name);
        const stat = yield* fs.stat(full);
        return stat.type === "File" ? name.replaceAll("\\", "/") : undefined;
      }),
    { concurrency: "unbounded" },
  );
  return files
    .filter((name): name is string => name !== undefined)
    .sort((a, b) => a.localeCompare(b));
});

const listObserved = (
  scope: {
    bucketName: string;
    accessKeyId: string;
    secretAccessKey: string;
    endpoint: string;
    region: RegionName;
  },
  prefix: string,
) =>
  withTigris(
    scope,
    s3.listObjectsV2
      .pages({
        Bucket: scope.bucketName,
        Prefix: prefix.length > 0 ? `${prefix}/` : undefined,
      })
      .pipe(
        Stream.flatMap((page) => Stream.fromIterable(page.Contents ?? [])),
        Stream.runFold(
          () => new Map<string, string | undefined>(),
          (observed, object) => {
            if (object.Key !== undefined) {
              observed.set(object.Key, object.ETag);
            }
            return observed;
          },
        ),
      ),
  );

const deleteKeys = (
  scope: {
    bucketName: string;
    accessKeyId: string;
    secretAccessKey: string;
    endpoint: string;
    region: RegionName;
  },
  keys: string[],
) =>
  withTigris(
    scope,
    Effect.forEach(Arr.chunksOf(keys, 1000), (batch) =>
      s3
        .deleteObjects({
          Bucket: scope.bucketName,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        })
        .pipe(Effect.map(({ Errors = [] }) => Errors)),
    ).pipe(
      Effect.map((errors) => errors.flat()),
      Effect.flatMap((refused) =>
        refused.length === 0
          ? Effect.void
          : Effect.fail(new TigrisObjectsNotDeleted({ bucketName: scope.bucketName, refused })),
      ),
    ),
  );

const prepareFiles = Effect.fn(function* (root: string, prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* walkFiles(root);
  const prepared = yield* Effect.forEach(
    files,
    (relative) =>
      Effect.gen(function* () {
        const body = yield* fs.readFile(path.join(root, relative));
        const key = prefix.length > 0 ? `${prefix}/${relative}` : relative;
        const contentType = contentTypeOf(relative);
        const cacheControl = cacheControlOf(relative);
        return { relative, key, body, contentType, cacheControl };
      }),
    { concurrency: "unbounded" },
  );
  const { version, objectHashes } = yield* Effect.sync(() => {
    const hash = createHash("sha256");
    const hashes: Record<string, string> = {};
    for (const file of prepared) {
      hash.update(file.relative);
      hash.update(file.body);
      hash.update(file.contentType);
      hash.update(file.cacheControl);
      hashes[file.relative] = createHash("md5").update(file.body).digest("hex");
    }
    return { version: hash.digest("hex"), objectHashes: hashes };
  });
  return { files, prepared, version, objectHashes };
});

export const AssetDeploymentProvider = () =>
  Provider.effect(
    AssetDeployment,
    Effect.succeed({
      list: () => Effect.succeed([]),
      diff: Effect.fn(function* ({ olds, news, output }) {
        if (output === undefined) return undefined;
        const newsBucket = Predicate.hasProperty(news, "bucket") ? news.bucket : undefined;
        const nextBucketName =
          !Output.isExpr(newsBucket) && newsBucket !== null && typeof newsBucket === "object"
            ? (asPlain(
                Predicate.hasProperty(newsBucket, "bucketName") ? newsBucket.bucketName : undefined,
              ) ?? asPlain(Predicate.hasProperty(newsBucket, "name") ? newsBucket.name : undefined))
            : undefined;
        if (nextBucketName !== undefined && nextBucketName !== output.bucketName) {
          return { action: "replace" as const };
        }
        const newsPrefix = Predicate.hasProperty(news, "prefix") ? news.prefix : undefined;
        const nextPrefix =
          typeof newsPrefix === "string" || newsPrefix === undefined
            ? normalizePrefix(newsPrefix)
            : undefined;
        if (nextPrefix !== undefined && nextPrefix !== output.prefix) {
          return { action: "update" as const };
        }
        if (!isResolved(news)) return undefined;
        if ((news.purge ?? true) !== (olds?.purge ?? true)) {
          return { action: "update" as const };
        }
        const path = yield* Path.Path;
        const root = path.isAbsolute(news.sourcePath)
          ? news.sourcePath
          : path.resolve(initialCwd, news.sourcePath);
        const { files, version, objectHashes } = yield* prepareFiles(
          root,
          normalizePrefix(news.prefix),
        );
        if (
          version !== output.version ||
          !deepEqual(files, output.files) ||
          (output.objectHashes !== undefined && !deepEqual(objectHashes, output.objectHashes)) ||
          ((news.purge ?? true) && output.strayKeys !== undefined && output.strayKeys.length > 0)
        ) {
          return { action: "update" as const };
        }
        return { action: "noop" as const };
      }),
      read: Effect.fn(function* ({ olds, output }) {
        if (output === undefined) return undefined;
        if (olds?.bucket === undefined) return output;
        const scope = yield* scopeOf(olds.bucket).pipe(
          Effect.catchTag("Fly.TigrisCredentialsMissing", () => Effect.undefined),
        );
        if (scope === undefined) return output;
        const observed = yield* listObserved(scope, output.prefix).pipe(
          Effect.catchTag("NoSuchBucket", () => Effect.undefined),
        );
        if (observed === undefined) return undefined;
        const keyOf = (file: string) =>
          output.prefix.length > 0 ? `${output.prefix}/${file}` : file;
        const objectHashes: Record<string, string> = {};
        for (const file of output.files) {
          const etag = observed.get(keyOf(file))?.replace(/^"|"$/g, "");
          if (etag !== undefined) objectHashes[file] = etag;
        }
        const desiredKeys = new Set(output.files.map(keyOf));
        return {
          ...output,
          objectHashes,
          strayKeys:
            (olds.purge ?? true)
              ? [...observed.keys()].filter((key) => !desiredKeys.has(key)).sort()
              : undefined,
        };
      }),
      reconcile: Effect.fn(function* ({ olds, news, output: previous, session }) {
        const path = yield* Path.Path;
        const scope = yield* scopeOf(news.bucket);
        const prefix = normalizePrefix(news.prefix);
        const root = path.isAbsolute(news.sourcePath)
          ? news.sourcePath
          : path.resolve(initialCwd, news.sourcePath);
        const { files, prepared, version, objectHashes } = yield* prepareFiles(root, prefix);
        const observed = yield* listObserved(scope, prefix);
        const desired = new Set(prepared.map((file) => file.key));
        const uploadedNewKeys: string[] = [];
        yield* Effect.gen(function* () {
          yield* Effect.all(
            prepared.flatMap((file) => {
              const expected = objectHashes[file.relative];
              const etag = observed.get(file.key)?.replace(/^"|"$/g, "");
              if (etag === expected) return [];
              const isNewKey = !observed.has(file.key);
              return [
                Effect.sync(() => {
                  if (isNewKey) uploadedNewKeys.push(file.key);
                }).pipe(
                  Effect.andThen(
                    withTigris(
                      scope,
                      s3.putObject({
                        Bucket: scope.bucketName,
                        Key: file.key,
                        Body: file.body,
                        ContentType: file.contentType,
                        CacheControl: file.cacheControl,
                      }),
                    ),
                  ),
                ),
              ];
            }),
            { concurrency: s3Concurrency },
          );

          if (news.purge ?? true) {
            const staleKeys = new Set([...observed.keys()].filter((key) => !desired.has(key)));
            if (
              previous !== undefined &&
              previous.bucketName === scope.bucketName &&
              previous.prefix !== prefix &&
              (olds?.purge ?? true)
            ) {
              const previousObserved = yield* listObserved(scope, previous.prefix);
              for (const key of previousObserved.keys()) {
                if (!desired.has(key)) staleKeys.add(key);
              }
            }
            if (staleKeys.size > 0) {
              yield* deleteKeys(scope, [...staleKeys]);
            }
          }
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) &&
            previous === undefined &&
            (news.purge ?? true) &&
            uploadedNewKeys.length > 0
              ? deleteKeys(scope, uploadedNewKeys).pipe(
                  Effect.tapError((error) =>
                    Effect.logWarning("Failed to roll back uploaded Tigris assets", error),
                  ),
                  Effect.ignore,
                )
              : Effect.void,
          ),
        );

        if (
          previous !== undefined &&
          previous.bucketName !== scope.bucketName &&
          olds?.bucket !== undefined &&
          (olds.purge ?? true)
        ) {
          const previousScope = yield* scopeOf(olds.bucket).pipe(
            Effect.catchTag("Fly.TigrisCredentialsMissing", () => Effect.undefined),
          );
          if (previousScope !== undefined && previousScope.bucketName === previous.bucketName) {
            const previousObserved = yield* listObserved(previousScope, previous.prefix).pipe(
              Effect.catchTag("NoSuchBucket", () => Effect.undefined),
            );
            if (previousObserved !== undefined && previousObserved.size > 0) {
              yield* deleteKeys(previousScope, [...previousObserved.keys()]).pipe(
                Effect.catchTag("NoSuchBucket", () => Effect.void),
              );
            }
          }
        }

        const output = {
          bucketName: scope.bucketName,
          prefix,
          version,
          fileCount: files.length,
          files: prepared.map((file) => file.relative),
          objectHashes,
          strayKeys: (news.purge ?? true) ? [] : undefined,
        };
        yield* session.note(
          `Uploaded ${output.fileCount} file(s) to tigris://${output.bucketName}/${output.prefix}`,
        );
        return output;
      }),
      delete: Effect.fn(
        function* ({ olds, output }) {
          if (!(olds.purge ?? true)) return;
          const scope = yield* scopeOf(olds.bucket);
          const observed = yield* listObserved(scope, output.prefix);
          yield* deleteKeys(scope, [...observed.keys()]);
        },
        Effect.catchTag("NoSuchBucket", () => Effect.void),
      ),
    }),
  );
