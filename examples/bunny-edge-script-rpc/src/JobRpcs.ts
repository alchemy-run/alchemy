import { Rpc, RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";
import { Job, JobId, JobNotFound, JobStoreUnavailable } from "./Job.ts";

const createJob = Rpc.make("createJob", {
  success: Job,
  error: JobStoreUnavailable,
  payload: { content: Schema.String },
});

const getJob = Rpc.make("getJob", {
  success: Job,
  error: Schema.Union([JobNotFound, JobStoreUnavailable]),
  payload: { jobId: JobId },
});

const deleteJob = Rpc.make("deleteJob", {
  error: JobStoreUnavailable,
  payload: { jobId: JobId },
});

/**
 * The procedures. The Edge Script serves them, and the test (or any client)
 * derives a typed client from the same value with `RpcClient.make`.
 */
export class JobRpcs extends RpcGroup.make(createJob, getJob, deleteJob) {}
