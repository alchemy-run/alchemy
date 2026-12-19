import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { serveProbes } from "../../bindingHost.ts";

const IMAGE = "us-docker.pkg.dev/cloudrun/container/hello";
const WORKER_IMAGE = "us-docker.pkg.dev/cloudrun/container/worker-pool";

/** Where the host mounts its scratch volumes. */
export const MEMORY_PATH = "/mnt/memory";
export const DISK_PATH = "/mnt/disk";

/** Service `GetService` reads (roles/run.viewer). */
export const Api = GCP.Run.Service("Api", {
  location: "us-central1",
  template: { containers: [{ image: IMAGE }] },
});

/** Private service `InvokeService` calls (roles/run.invoker). */
export const Callee = GCP.Run.Service("Callee", {
  location: "us-central1",
  template: { containers: [{ image: IMAGE }] },
});

/** Worker pool `GetWorkerPool` reads (roles/run.viewer). */
export const Workers = GCP.Run.WorkerPool("Workers", {
  location: "us-central1",
  template: { containers: [{ image: WORKER_IMAGE }] },
});

/** Job `RunJob` executes (roles/run.jobsExecutorWithOverrides). */
export const Migrate = GCP.Run.Job("Migrate", {
  location: "us-central1",
  containers: [{ image: "us-docker.pkg.dev/cloudrun/container/job:latest" }],
});

/**
 * Effect-native Cloud Run service exercising every Cloud Run binding as its
 * own runtime service account. Deployed from {@link ../Bindings.test.ts}.
 */
export default class RunBindingsHost extends GCP.Function<RunBindingsHost>()(
  "RunBindingsHost",
  { main: import.meta.url, location: "us-central1", invokerIamDisabled: true },
  Effect.gen(function* () {
    const getService = yield* GCP.Run.GetService(Api);
    const getWorkerPool = yield* GCP.Run.GetWorkerPool(Workers);
    const runJob = yield* GCP.Run.RunJob(Migrate);
    const callee = yield* GCP.Run.InvokeService(Callee);
    const memory = yield* GCP.Run.MountInMemoryVolume({ path: MEMORY_PATH, sizeLimit: "64Mi" });
    const disk = yield* GCP.Run.MountEphemeralDisk({ path: DISK_PATH, sizeLimit: "1Gi" });
    const fs = yield* FileSystem.FileSystem;

    /** Write a file into a mounted volume and read it back. */
    const roundTrip = (path: string) =>
      Effect.gen(function* () {
        const file = `${path}/probe.txt`;
        yield* fs.writeFileString(file, `written to ${path}`);
        return { path, text: yield* fs.readFileString(file) };
      });

    return {
      fetch: serveProbes({
        getService: getService(),
        mountInMemoryVolume: roundTrip(memory.path),
        mountEphemeralDisk: roundTrip(disk.path),
        getWorkerPool: getWorkerPool(),
        runJob: runJob(),
        invokeService: Effect.gen(function* () {
          const response = yield* callee.fetch("/");
          return { status: response.status, text: yield* response.text };
        }),
      }),
    };
  }).pipe(
    Effect.provide(GCP.Run.GetServiceHttp),
    Effect.provide(GCP.Run.GetWorkerPoolHttp),
    Effect.provide(GCP.Run.RunJobHttp),
    Effect.provide(GCP.Run.InvokeServiceHttp),
    Effect.provide(GCP.Run.MountInMemoryVolumeLive),
    Effect.provide(GCP.Run.MountEphemeralDiskLive),
  ),
) {}
