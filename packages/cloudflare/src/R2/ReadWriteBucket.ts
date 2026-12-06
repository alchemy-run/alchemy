import * as Binding from "alchemy/Binding";
import type { ReadWriteBucketClient } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

/**
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface ReadWriteBucket extends Binding.Service<
  ReadWriteBucket,
  "Cloudflare.R2.ReadWriteBucket",
  (bucket: Bucket) => Effect.Effect<ReadWriteBucketClient>
> {}

export const ReadWriteBucket = Binding.Service<ReadWriteBucket>("Cloudflare.R2.ReadWriteBucket");

export type { ReadWriteBucketClient } from "alchemy/Workers/Workerd/R2";
