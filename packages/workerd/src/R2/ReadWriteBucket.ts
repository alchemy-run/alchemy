import * as Binding from "alchemy/Binding";
import type { ReadWriteBucketClient } from "alchemy/Workers/Workerd/R2";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

export type { ReadWriteBucketClient } from "alchemy/Workers/Workerd/R2";

/**
 * Bind a {@link Bucket} to a Worker and obtain its Effect client:
 * `head`, `get`, `list`, `put`, `delete` and multipart uploads.
 *
 * `ReadWriteBucket` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.R2.ReadWriteBucket(Uploads)`.
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface ReadWriteBucket extends Binding.Service<
  ReadWriteBucket,
  "Workerd.R2.ReadWriteBucket",
  (bucket: Bucket) => Effect.Effect<ReadWriteBucketClient>
> {}

export const ReadWriteBucket = Binding.Service<ReadWriteBucket>("Workerd.R2.ReadWriteBucket");
