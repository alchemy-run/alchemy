import * as WorkerdAWS from "@alchemy.run/workerd/AWS";
import * as Layer from "effect/Layer";

/** The S3 bucket the pool's tasks share, emptied when the stack is destroyed. */
export const Bucket = WorkerdAWS.S3Bucket("DefaultState", { forceDestroy: true });

/** Two Fargate tasks. */
export const Default = WorkerdAWS.EcsPool("Default", { replicas: 2 }).pipe(Layer.provide(Bucket));
