import * as WorkerdAWS from "@alchemy.run/workerd/AWS";

/** Two Fargate tasks, with an S3 bucket of the pool's own as the cluster's bucket. */
export const Default = WorkerdAWS.EcsPool("Default", { replicas: 2 });
