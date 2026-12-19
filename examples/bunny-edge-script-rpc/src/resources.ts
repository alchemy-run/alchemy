import * as Bunny from "@alchemy.run/bunny";

/** The storage zone that holds the jobs: one file per job, `jobs/<id>.json`. */
export const Jobs = Bunny.Storage.StorageZone("Jobs", {});

/** The directory every job lives in. */
export const JOB_DIRECTORY = "jobs/";
