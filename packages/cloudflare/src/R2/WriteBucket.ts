import * as Binding from "alchemy/Binding";
import type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import type { Bucket } from "./Bucket.ts";

/**
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface WriteBucket extends Binding.Service<
  WriteBucket,
  "Cloudflare.R2.WriteBucket",
  (bucket: Bucket) => Effect.Effect<WriteBucketClient>
> {}

export const WriteBucket = Binding.Service<WriteBucket>("Cloudflare.R2.WriteBucket");

export type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";
