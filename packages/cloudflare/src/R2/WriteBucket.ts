import * as Binding from "alchemy/Binding";
import type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import type { BindingNameOptions } from "../Workers/WorkerBinding.ts";
import type { Bucket } from "./Bucket.ts";

/**
 * Write R2 objects from an Effect-native Worker.
 *
 * The native binding is registered under the bucket's logical id by
 * default. Pass `{ binding: "MEDIA" }` to reuse a binding already declared
 * on the Worker's `env`; this does not register another name. The option
 * has no effect on HTTP/local clients.
 *
 * ### Using a declared Worker binding
 * **Example:** Write through an aliased R2 binding
 * ```typescript
 * // The host Worker declares env: { MEDIA: MyBucket }.
 * const media = yield* Cloudflare.R2.WriteBucket(MyBucket, { binding: "MEDIA" });
 * yield* media.put("message.txt", "hello");
 * ```
 *
 * @binding
 * @product R2
 * @category Storage & Databases
 */
export interface WriteBucket extends Binding.Service<
  WriteBucket,
  "Cloudflare.R2.WriteBucket",
  (bucket: Bucket, options?: BindingNameOptions) => Effect.Effect<WriteBucketClient>
> {}

export const WriteBucket = Binding.Service<WriteBucket>("Cloudflare.R2.WriteBucket");

export type { WriteBucketClient } from "alchemy/Workers/Workerd/R2";
