import * as S3 from "@distilled.cloud/s3";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as YandexBindings from "../YandexBindings.ts";
import type { Bucket } from "./Bucket.ts";

/**
 * Shared scaffolding for the Object Storage capabilities.
 *
 * NOT exported from `index.ts`. Each capability is one Object Storage IAM
 * role (`storage.viewer`, `storage.uploader`, …): its layer is a thin
 * `Layer.effect(Cap, makeBucketRoleBinding({ … }))` naming the role and the
 * S3 operations the role allows.
 *
 * - the deploy-time half assigns the role on the bound bucket only, to the
 *   host's service account (see `YandexBindings.Bind`);
 * - the runtime client holds one method per allowed S3 operation, with the
 *   bucket's name injected as `Bucket`. Operations run through Object
 *   Storage's S3 API with the host's IAM token.
 */

/** An S3 operation, as its `S3` export name. */
type S3Name = keyof typeof S3;

/** Checks at compile time that every name is an `S3` export. */
const operations = <const T extends readonly S3Name[]>(names: T) => names;

/** One operation of a bucket client: its request without `Bucket`. */
export type BucketOperation<Op> = Op extends (
  input: infer I,
) => Effect.Effect<infer A, infer E, infer _R>
  ? (request: Omit<I, "Bucket" | "region">) => Effect.Effect<A, E, RuntimeContext>
  : never;

/** A client with one method per operation in `K`. */
export type BucketClient<K extends OperationName> = {
  readonly [N in K]: BucketOperation<(typeof S3)[N]>;
};

// Object reads: everything storage.viewer does with data.
const OBJECT_READ = operations([
  "getObject",
  "headObject",
  "listObjectsV2",
  "listObjectVersions",
  "getObjectTagging",
  "listMultipartUploads",
  "listParts",
]);

// Bucket settings storage.viewer may read.
const CONFIG_READ = operations([
  "getBucketCors",
  "getBucketLifecycleConfiguration",
  "getBucketWebsite",
  "getBucketVersioning",
  "getBucketEncryption",
  "getBucketTagging",
]);

// Object writes storage.uploader adds; it can't delete.
const OBJECT_WRITE = operations([
  "putObject",
  "putObjectTagging",
  "createMultipartUpload",
  "uploadPart",
  "completeMultipartUpload",
  "abortMultipartUpload",
]);

// Bucket settings storage.configurer manages.
const CONFIG_WRITE = operations([
  "putBucketCors",
  "deleteBucketCors",
  "putBucketLifecycleConfiguration",
  "deleteBucketLifecycle",
  "putBucketWebsite",
  "deleteBucketWebsite",
  "putBucketEncryption",
  "deleteBucketEncryption",
]);

const POLICY = operations(["getBucketPolicy", "putBucketPolicy", "deleteBucketPolicy"]);

const ACL_READ = operations(["getBucketAcl", "getObjectAcl"]);

/** The S3 operations each Object Storage role allows on a bucket. */
export const ROLE_OPERATIONS = {
  /** `storage.viewer`: read objects and bucket settings, list. */
  viewer: [...OBJECT_READ, ...CONFIG_READ],
  /** `storage.configViewer`: read settings, policies and ACLs, never data. */
  configViewer: [...CONFIG_READ, "getBucketPolicy", ...ACL_READ],
  /** `storage.configurer`: manage settings and policies, never data or ACLs. */
  configurer: [...CONFIG_READ, ...CONFIG_WRITE, ...POLICY],
  /** `storage.uploader`: viewer, plus upload and overwrite objects. */
  uploader: [...OBJECT_READ, ...CONFIG_READ, ...OBJECT_WRITE],
  /** `storage.editor`: uploader, plus delete and copy objects and change settings. */
  editor: [
    ...OBJECT_READ,
    ...CONFIG_READ,
    ...OBJECT_WRITE,
    "deleteObject",
    "deleteObjects",
    "copyObject",
    "deleteObjectTagging",
    ...CONFIG_WRITE,
    "putBucketTagging",
    "deleteBucketTagging",
  ],
  /** `storage.admin`: everything, including policies, ACLs and versioning. */
  admin: [
    ...OBJECT_READ,
    ...CONFIG_READ,
    ...OBJECT_WRITE,
    "deleteObject",
    "deleteObjects",
    "copyObject",
    "deleteObjectTagging",
    ...CONFIG_WRITE,
    "putBucketTagging",
    "deleteBucketTagging",
    ...POLICY,
    ...ACL_READ,
    "putBucketAcl",
    "putObjectAcl",
    "putBucketVersioning",
  ],
} as const;

export type RoleOperations = typeof ROLE_OPERATIONS;

/** Every operation some role allows. */
export type OperationName = RoleOperations[keyof RoleOperations][number];

/** What a resolved operation fails with: one of the S3 operation's tagged errors. */
type OperationError = { readonly _tag: string };

/** An S3 operation with its services captured. */
type ResolvedOperation = (input: object) => Effect.Effect<unknown, OperationError>;

/** An `S3` operation by name, typed by what every operation shares. */
const s3Operation = (name: OperationName) =>
  (
    S3 as unknown as Record<
      OperationName,
      (input: object) => Effect.Effect<unknown, OperationError, never>
    >
  )[name];

/**
 * Build a capability's layer effect: assign `roleId` on the bound bucket
 * and return a client with `operations`.
 */
export const makeBucketRoleBinding = <const K extends OperationName>(options: {
  /** Fully-qualified binding tag, e.g. `YandexCloud.Storage.BucketUploader`. */
  tag: string;
  /** The Object Storage role, e.g. `storage.uploader`. */
  roleId: string;
  /** The S3 operations the role allows. */
  operations: readonly K[];
}) =>
  Effect.gen(function* () {
    const bind = yield* YandexBindings.Bind;
    // Resolve every operation once, with the host's credentials and Object
    // Storage's endpoint.
    const resolved = {} as Record<K, ResolvedOperation>;
    for (const name of options.operations) {
      const operation = s3Operation(name);
      resolved[name] = yield* YandexBindings.withCredentials((input: object) =>
        operation(input).pipe(Effect.provide(AwsCompatible.layerS3())),
      );
    }
    return Effect.fn(function* (bucket: Bucket) {
      const bucketName = yield* bucket.bucketName;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${bucket})`({
          accessBindings: [
            {
              roleId: options.roleId,
              // A bucket's access bindings are keyed by its id, not its name.
              resource: { type: "storage.bucket", id: bucket.bucketId },
            },
          ],
        });
      }
      const client = {} as Record<K, ResolvedOperation>;
      for (const name of options.operations) {
        client[name] = (request: object) =>
          Effect.flatMap(bucketName, (Bucket) => resolved[name]({ ...request, Bucket }));
      }
      return client as unknown as BucketClient<K>;
    });
  });
