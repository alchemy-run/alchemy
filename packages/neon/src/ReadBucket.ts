import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";
import type { RuntimeStorageMethods, StorageBindingOptions } from "./StorageBinding.ts";

export interface ReadBucketClient extends RuntimeStorageMethods<
  "get" | "head" | "list" | "presignGet"
> {}

/**
 * Read/list storage on a branch. The bucket name limits this client's surface,
 * not credential authorization. Injected Function credentials remain available
 * to the entire process; this is not a Function-level security sandbox.
 *
 * ### Read Objects
 * **Example:** Bind a bucket in Function initialization
 * ```typescript
 * const files = yield* Neon.ReadBucket(uploads);
 * const object = yield* files.get("welcome.txt");
 * ```
 *
 * ### Presign Downloads
 * `presignGet` takes S3's `GetObject` fields besides the key, plus
 * `expiresIn`, and signs each one. It does not make the bucket public.
 *
 * **Example:** A one-minute download served as an attachment
 * ```typescript
 * const { url } = yield* files.presignGet("reports/2026.pdf", {
 *   ResponseContentDisposition: 'attachment; filename="report.pdf"',
 *   expiresIn: 60,
 * });
 * ```
 *
 * @binding
 * @product Bucket
 */
export interface ReadBucket extends Binding.Service<
  ReadBucket,
  "Neon.ReadBucket",
  (bucket: Bucket, options?: StorageBindingOptions) => Effect.Effect<ReadBucketClient>
> {}
export const ReadBucket = Binding.Service<ReadBucket>("Neon.ReadBucket");
