import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { BucketClient, RoleOperations } from "./BindingHttp.ts";
import type { Bucket } from "./Bucket.ts";

/** The client {@link BucketConfigurer} returns: the S3 operations `storage.configurer` allows. */
export type BucketConfigurerClient = BucketClient<RoleOperations["configurer"][number]>;

/**
 * The `storage.configurer` role on one Object Storage bucket. Manage the bucket's settings and access policy (CORS, lifecycle, website, encryption, policy), never its objects or ACLs.
 *
 * Binding it to a Cloud Function assigns `storage.configurer` on this bucket only to
 * the function's service account; the client's operations run with the
 * function's IAM token. Provide the implementation with
 * `Effect.provide(YandexCloud.Storage.BucketConfigurerHttp)`.
 *
 * @see https://yandex.cloud/docs/storage/security/
 *
 * ### Set the bucket's CORS rules
 * **Example:** Set the bucket's CORS rules from a function
 * ```typescript
 * // init
 * const bucket = yield* YandexCloud.Storage.BucketConfigurer(Uploads);
 *
 * // runtime
 * yield* bucket.putBucketCors({
 *   CORSConfiguration: {
 *     CORSRules: [{ AllowedMethods: ["GET"], AllowedOrigins: ["*"] }],
 *   },
 * });
 * ```
 *
 * @binding
 */
export interface BucketConfigurer extends Binding.Service<
  BucketConfigurer,
  "YandexCloud.Storage.BucketConfigurer",
  (bucket: Bucket) => Effect.Effect<BucketConfigurerClient>
> {}

export const BucketConfigurer = Binding.Service<BucketConfigurer>(
  "YandexCloud.Storage.BucketConfigurer",
);
