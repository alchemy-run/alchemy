import { makeReadWriteR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeBucketBinding } from "./BucketBinding.ts";
import { ReadWriteBucket } from "./ReadWriteBucket.ts";

/**
 * Implementation of the {@link ReadWriteBucket} binding that uses a Worker
 * binding.
 */
export const ReadWriteBucketBinding = Layer.effect(
  ReadWriteBucket,
  Effect.suspend(() => makeBucketBinding({ makeClient: makeReadWrite })),
);

export const makeReadWrite = makeReadWriteR2Client;
