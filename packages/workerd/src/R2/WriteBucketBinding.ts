import { bindingName } from "alchemy/Util/BindingName";
import { makeR2BucketHelpers, makeWriteR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Bucket } from "./Bucket.ts";
import { WriteBucket } from "./WriteBucket.ts";

/** Implementation of the {@link WriteBucket} binding over the Worker's native R2 binding. */
export const WriteBucketBinding = Layer.effect(
  WriteBucket,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (bucket: Bucket) => ({
        type: "r2_bucket",
        name: bindingName(bucket),
        bucket: bucket.bucketName,
      }),
      makeClient: (env, name) => makeWriteR2Client(makeR2BucketHelpers(env, name)),
    }),
  ),
);
