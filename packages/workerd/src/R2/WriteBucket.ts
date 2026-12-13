import * as Binding from "alchemy/Binding";
import type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

export type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";

/**
 * Bind a {@link Bucket} to a Worker and obtain its Effect client:
 * `put`, `delete` and multipart uploads.
 *
 * `WriteBucket` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.R2.WriteBucket(Uploads)`.
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface WriteBucket extends Binding.Service<
  WriteBucket,
  "Workerd.R2.WriteBucket",
  (bucket: Bucket) => Effect.Effect<WriteBucketClient>
> {}

export const WriteBucket = Binding.Service<WriteBucket>("Workerd.R2.WriteBucket");
