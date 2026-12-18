import { makeReadR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeBucketBinding } from "./BucketBinding.ts";
import { ReadBucket } from "./ReadBucket.ts";

/**
 * Implementation of the {@link ReadBucket} binding that uses a Worker
 * binding.
 */
export const ReadBucketBinding = Layer.effect(
  ReadBucket,
  Effect.suspend(() => makeBucketBinding({ makeClient: makeRead })),
);

export const makeRead = makeReadR2Client;
