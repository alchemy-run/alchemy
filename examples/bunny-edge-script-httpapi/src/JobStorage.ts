import * as Bunny from "@alchemy.run/bunny";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Job, JobStoreUnavailable } from "./Job.ts";
import { JOB_DIRECTORY, Jobs } from "./resources.ts";

/**
 * Where jobs live. The API depends on this interface, not on bunny.net, so a
 * test or another cloud can swap the implementation.
 */
export class JobStorage extends Context.Service<
  JobStorage,
  {
    putJob(job: Job): Effect.Effect<Job, JobStoreUnavailable, RuntimeContext>;
    getJob(id: string): Effect.Effect<Job | undefined, JobStoreUnavailable, RuntimeContext>;
    listJobs(): Effect.Effect<readonly Job[], JobStoreUnavailable, RuntimeContext>;
    deleteJob(id: string): Effect.Effect<void, JobStoreUnavailable, RuntimeContext>;
  }
>()("JobStorage") {}

/** Map a typed error to the API's error, keeping only its tag. */
const unavailable = (error: { readonly _tag: string }) =>
  new JobStoreUnavailable({ reason: error._tag });

const pathOf = (id: string) => `${JOB_DIRECTORY}${id}.json`;

const decodeJob = Schema.decodeUnknownEffect(Schema.fromJsonString(Job));

/**
 * {@link JobStorage} on Edge Storage. `ReadWriteZone` binds the zone's
 * password into the script as a secret and returns a typed client. The
 * password reaches the `Jobs` zone only.
 */
export const JobStorageZone = Layer.effect(
  JobStorage,
  Effect.gen(function* () {
    const zone = yield* Jobs;
    const files = yield* Bunny.Storage.ReadWriteZone(zone);

    const getJob = (id: string) =>
      files.downloadFile(pathOf(id)).pipe(
        Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
        Effect.flatMap(decodeJob),
        Effect.catchTag("ObjectNotFound", () => Effect.succeed(undefined)),
        Effect.mapError(unavailable),
      );

    return JobStorage.of({
      putJob: (job) =>
        files
          .uploadFile(pathOf(job.id), JSON.stringify(job))
          .pipe(Effect.as(job), Effect.mapError(unavailable)),
      getJob,
      // One request per job keeps the example short: Edge Storage lists a
      // directory's files, not their content.
      listJobs: () =>
        files.listFiles(JOB_DIRECTORY).pipe(
          Effect.mapError(unavailable),
          Effect.flatMap((objects) =>
            Effect.forEach(
              objects.filter((object) => !object.IsDirectory),
              (object) => getJob((object.ObjectName ?? "").replace(/\.json$/, "")),
              { concurrency: 5 },
            ),
          ),
          Effect.map((jobs) => jobs.filter((job) => job !== undefined)),
        ),
      // A missing file succeeds, so DELETE is idempotent.
      deleteJob: (id) =>
        files.deleteFile(pathOf(id)).pipe(
          Effect.asVoid,
          Effect.catchTag("ObjectNotFound", () => Effect.void),
          Effect.mapError(unavailable),
        ),
    });
  }),
).pipe(Layer.provide(Bunny.Storage.ReadWriteZoneHttp));
