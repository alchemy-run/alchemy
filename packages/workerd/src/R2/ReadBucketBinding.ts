import { bindingName } from "alchemy/Util/BindingName";
import { makeR2BucketHelpers, makeReadR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Bucket } from "./Bucket.ts";
import { ReadBucket } from "./ReadBucket.ts";

/** Implementation of the {@link ReadBucket} binding over the Worker's native R2 binding. */
export const ReadBucketBinding = Layer.effect(
  ReadBucket,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (bucket: Bucket) => ({
        type: "r2_bucket",
        name: bindingName(bucket),
        bucket: bucket.bucketName,
      }),
      makeClient: (env, name) => makeReadR2Client(makeR2BucketHelpers(env, name)),
    }),
  ),
);
