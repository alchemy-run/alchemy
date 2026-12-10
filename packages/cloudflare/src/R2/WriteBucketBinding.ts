import { makeWriteR2Client } from "alchemy/Workers/Workerd/R2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeBucketBinding } from "./BucketBinding.ts";
import { WriteBucket } from "./WriteBucket.ts";

/**
 * Implementation of the {@link WriteBucket} binding that uses a Worker
 * binding.
 */
export const WriteBucketBinding = Layer.effect(
  WriteBucket,
  Effect.suspend(() => makeBucketBinding({ makeClient: makeWrite })),
);

export const makeWrite = makeWriteR2Client;
