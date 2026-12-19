import * as Binding from "alchemy/Binding";
import type { ReadBucketClient } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

/**
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface ReadBucket extends Binding.Service<
  ReadBucket,
  "Cloudflare.R2.ReadBucket",
  (bucket: Bucket) => Effect.Effect<ReadBucketClient>
> {}

export const ReadBucket = Binding.Service<ReadBucket>("Cloudflare.R2.ReadBucket");

export type { ReadBucketClient } from "alchemy/Workers/Workerd/R2";
