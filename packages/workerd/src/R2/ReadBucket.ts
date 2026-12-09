import * as Binding from "alchemy/Binding";
import type { ReadBucketClient } from "alchemy/Workers/Workerd/R2";
import type * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

export type { ReadBucketClient } from "alchemy/Workers/Workerd/R2";

/**
 * Bind a {@link Bucket} to a Worker and obtain its Effect client:
 * `head`, `get` and `list`.
 *
 * `ReadBucket` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.R2.ReadBucket(Uploads)`.
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface ReadBucket extends Binding.Service<
  ReadBucket,
  "Workerd.R2.ReadBucket",
  (bucket: Bucket) => Effect.Effect<ReadBucketClient>
> {}

export const ReadBucket = Binding.Service<ReadBucket>("Workerd.R2.ReadBucket");
