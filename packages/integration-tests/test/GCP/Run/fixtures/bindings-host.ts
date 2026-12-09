import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { recordAuditLogs } from "../../auditLogs.ts";
import { outcome, probeParam, serveProbes } from "../../bindingHost.ts";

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

/** Service, worker pool and job the generated revision/execution bindings bind. */
export const GenApi = GCP.Run.Service("GenApi", {
  location: "us-central1",
  template: { containers: [{ image: IMAGE }] },
});
export const GenWorkers = GCP.Run.WorkerPool("GenWorkers", {
  location: "us-central1",
  template: { containers: [{ image: WORKER_IMAGE }] },
});
export const GenJob = GCP.Run.Job("GenJob", {
  location: "us-central1",
  containers: [{ image: "us-docker.pkg.dev/cloudrun/container/job:latest" }],
});

/**
 * Effect-native Cloud Run service exercising every Cloud Run binding as its
 * own runtime service account. Deployed from {@link ../Bindings.test.ts}.
 */

/** Bucket the audit-log consumers record entries in. */
export const AuditMarkers = GCP.Storage.Bucket("AuditMarkers", {
  location: "US-CENTRAL1",
  forceDestroy: true,
});

export default class RunBindingsHost extends GCP.Function<RunBindingsHost>()(
  "RunBindingsHost",
  { main: import.meta.url, location: "us-central1", invokerIamDisabled: true },
  Effect.gen(function* () {
    const putMarker = yield* GCP.Storage.PutObject(AuditMarkers);
    yield* GCP.Run.consumeServiceAuditLogs(
      GenApi,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("service", putMarker),
    );
    yield* GCP.Run.consumeJobAuditLogs(
      GenJob,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("job", putMarker),
    );
    yield* GCP.Run.consumeWorkerPoolAuditLogs(
      GenWorkers,
      { methods: ["SetIamPolicy"] },
      recordAuditLogs("workerPool", putMarker),
    );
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

    const getJob = yield* GCP.Run.GetJob(GenJob);
    const listExecutions = yield* GCP.Run.ListJobExecutions(GenJob);
    const getExecution = yield* GCP.Run.GetJobExecution(GenJob);
    const listTasks = yield* GCP.Run.ListJobExecutionTasks(GenJob);
    const getTask = yield* GCP.Run.GetJobExecutionTask(GenJob);
    const cancelExecution = yield* GCP.Run.CancelJobExecution(GenJob);
    const deleteExecution = yield* GCP.Run.DeleteJobExecution(GenJob);
    const listRevisions = yield* GCP.Run.ListServiceRevisions(GenApi);
    const getRevision = yield* GCP.Run.GetServiceRevision(GenApi);
    const deleteRevision = yield* GCP.Run.DeleteServiceRevision(GenApi);
    const listPoolRevisions = yield* GCP.Run.ListWorkerPoolRevisions(GenWorkers);
    const getPoolRevision = yield* GCP.Run.GetWorkerPoolRevision(GenWorkers);
    const deletePoolRevision = yield* GCP.Run.DeleteWorkerPoolRevision(GenWorkers);

    const listServices = yield* GCP.Run.ListServices();
    const listJobs = yield* GCP.Run.ListJobs();
    const listWorkerPools = yield* GCP.Run.ListWorkerPools();
    const listInstances = yield* GCP.Run.ListInstances();

    const execution = probeParam("execution");

    return {
      fetch: serveProbes({
        project: Effect.gen(function* () {
          const location = "us-central1";
          const services = yield* listServices({ location, pageSize: 1000 });
          const jobs = yield* listJobs({ location, pageSize: 1000 });
          const pools = yield* listWorkerPools({ location, pageSize: 1000 });
          const instances = yield* listInstances({ location, pageSize: 1000 });
          return {
            services: (services.services ?? []).map((item) => item.name),
            jobs: (jobs.jobs ?? []).map((item) => item.name),
            pools: (pools.workerPools ?? []).map((item) => item.name),
            instances: instances.instances ?? [],
          };
        }),
        getJob: getJob(),
        listExecutions: listExecutions(),
        execution: Effect.gen(function* () {
          const id = yield* execution;
          const got = yield* getExecution({ execution: id });
          const tasks = yield* listTasks({ execution: id });
          const task = tasks.tasks?.[0]?.name?.split("/").at(-1) ?? "";
          return { execution: got, tasks, task: yield* getTask({ execution: id, task }) };
        }),
        cancelExecution: Effect.flatMap(execution, (id) => cancelExecution({ execution: id })),
        deleteExecution: Effect.flatMap(execution, (id) => deleteExecution({ execution: id })),
        revisions: Effect.gen(function* () {
          const listed = yield* listRevisions();
          const revision = listed.revisions?.[0]?.name?.split("/").at(-1) ?? "";
          return {
            listed,
            got: yield* getRevision({ revision }),
            // The serving revision can't be deleted.
            delete: yield* outcome(deleteRevision({ revision })),
          };
        }),
        poolRevisions: Effect.gen(function* () {
          const listed = yield* listPoolRevisions();
          const revision = listed.revisions?.[0]?.name?.split("/").at(-1) ?? "";
          return {
            listed,
            got: yield* getPoolRevision({ revision }),
            delete: yield* outcome(deletePoolRevision({ revision })),
          };
        }),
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
    Effect.provide(
      Layer.mergeAll(
        GCP.Run.ListServicesHttp,
        GCP.Run.ListJobsHttp,
        GCP.Run.ListWorkerPoolsHttp,
        GCP.Run.ListInstancesHttp,
        GCP.Logging.AuditLogEventSourceLive.pipe(Layer.provideMerge(GCP.Run.TopicEventSource)),
        GCP.Storage.PutObjectHttp,
        GCP.Run.GetJobHttp,
        GCP.Run.ListJobExecutionsHttp,
        GCP.Run.GetJobExecutionHttp,
        GCP.Run.ListJobExecutionTasksHttp,
        GCP.Run.GetJobExecutionTaskHttp,
        GCP.Run.CancelJobExecutionHttp,
        GCP.Run.DeleteJobExecutionHttp,
        GCP.Run.ListServiceRevisionsHttp,
        GCP.Run.GetServiceRevisionHttp,
        GCP.Run.DeleteServiceRevisionHttp,
        GCP.Run.ListWorkerPoolRevisionsHttp,
        GCP.Run.GetWorkerPoolRevisionHttp,
        GCP.Run.DeleteWorkerPoolRevisionHttp,
        GCP.Run.MountInMemoryVolumeLive,
        GCP.Run.MountEphemeralDiskLive,
      ),
    ),
  ),
) {}
