import { bindingName } from "alchemy/Util/BindingName";
import { makeR2BucketHelpers, makeReadWriteR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Bucket } from "./Bucket.ts";
import { ReadWriteBucket } from "./ReadWriteBucket.ts";

/** Implementation of the {@link ReadWriteBucket} binding over the Worker's native R2 binding. */
export const ReadWriteBucketBinding = Layer.effect(
  ReadWriteBucket,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (bucket: Bucket) => ({
        type: "r2_bucket",
        name: bindingName(bucket),
        bucket: bucket.bucketName,
      }),
      makeClient: (env, name) => makeReadWriteR2Client(makeR2BucketHelpers(env, name)),
    }),
  ),
);
