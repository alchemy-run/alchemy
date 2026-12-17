import * as WorkerdAWS from "@alchemy.run/workerd/AWS";
import * as Layer from "effect/Layer";

/** The S3 bucket the pool's instances share, emptied when the stack is destroyed. */
export const Bucket = WorkerdAWS.S3Bucket("Ec2State", { forceDestroy: true });

/** Two EC2 instances. */
export const Default = WorkerdAWS.Ec2Pool("Ec2Pool", { replicas: 2 }).pipe(Layer.provide(Bucket));
