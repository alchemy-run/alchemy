// An Effect Edge Script that serves Effect RPC: this file is both the
// declaration the stack deploys and the program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { RpcSerialization, RpcServer } from "effect/rpc";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Job, JobNotFound, JobStoreUnavailable } from "./Job.ts";
import { JobRpcs } from "./JobRpcs.ts";
import { JOB_DIRECTORY, Jobs } from "./resources.ts";

/** Map a typed error to the declared error, keeping only its tag. */
const unavailable = (error: { readonly _tag: string }) =>
  new JobStoreUnavailable({ reason: error._tag });

const pathOf = (jobId: string) => `${JOB_DIRECTORY}${jobId}.json`;

const decodeJob = Schema.decodeUnknownEffect(Schema.fromJsonString(Job));

export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: binds the zone's password into the script as a secret.
    const zone = yield* Jobs;
    const files = yield* Bunny.Storage.ReadWriteZone(zone);

    const handlers = JobRpcs.toLayer({
      createJob: ({ content }) =>
        Effect.gen(function* () {
          const job: Job = {
            id: crypto.randomUUID(),
            content,
            createdAt: new Date().toISOString(),
          };
          yield* files.uploadFile(pathOf(job.id), JSON.stringify(job));
          return job;
        }).pipe(
          Effect.mapError(unavailable),
          // RPC handlers do not carry Alchemy's runtime marker; they run inside the script.
          Effect.provide(RuntimeContext.phantom),
        ),
      getJob: ({ jobId }) =>
        files.downloadFile(pathOf(jobId)).pipe(
          Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
          Effect.flatMap(decodeJob),
          Effect.catchTag("ObjectNotFound", () => Effect.fail(new JobNotFound({ jobId }))),
          Effect.mapError((error) => (error instanceof JobNotFound ? error : unavailable(error))),
          Effect.provide(RuntimeContext.phantom),
        ),
      // A missing file succeeds, so deleting twice is fine.
      deleteJob: ({ jobId }) =>
        files.deleteFile(pathOf(jobId)).pipe(
          Effect.asVoid,
          Effect.catchTag("ObjectNotFound", () => Effect.void),
          Effect.mapError(unavailable),
          Effect.provide(RuntimeContext.phantom),
        ),
    });

    const rpc = yield* RpcServer.toHttpEffect(JobRpcs).pipe(
      Effect.provide(Layer.mergeAll(handlers, RpcSerialization.layerJson)),
    );

    return {
      // The script is served through a pull zone: nothing it answers is cached.
      fetch: Effect.map(rpc, HttpServerResponse.setHeader("cache-control", "no-store")),
    };
  }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
) {}
