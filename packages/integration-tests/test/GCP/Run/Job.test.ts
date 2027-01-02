import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudrun from "@distilled.cloud/gcp/run_v2";
import * as storage from "@distilled.cloud/gcp/storage_v1";
import * as Drift from "alchemy/Drift";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { expectSourceChangeUpdates } from "../../Utils/SourceChange.ts";
import { expectFound } from "../lookup.ts";
import MarkerJobUnmounted from "./fixtures/job-unmounted.ts";
import MarkerJob, {
  BUCKET_PATH,
  MARKER_OBJECT,
  MarkerBucket,
  MOUNTED_OBJECT,
  SCRATCH_PATH,
} from "./fixtures/job.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const IMAGE = "us-docker.pkg.dev/cloudrun/container/job:latest";
// The same image under another reference, to tell the `image` shorthand apart.
const SHORTHAND_IMAGE = "us-docker.pkg.dev/cloudrun/container/job";

class JobRunNotReady extends Data.TaggedError("JobRunNotReady")<{
  reason: string;
}> {}

const waitUntilGone = (name: string) =>
  cloudrun.getProjectsLocationsJobs({ name }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "create, update, and delete a job",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            location: "us-central1",
            labels: { env: "test" },
            containers: [{ image: IMAGE }],
          });
        }),
      );
      yield* expectFound(
        GCP.Run.Job.lookup({ jobId: created.jobId, location: created.location }),
        created,
      );

      expect(created.name).toContain("/jobs/");
      expect(created.jobId).toEqual(expect.any(String));
      expect(created.location).toEqual("us-central1");
      expect(created.labels).toMatchObject({ env: "test" });
      expect(created.image).toEqual(IMAGE);

      const fetched = yield* cloudrun.getProjectsLocationsJobs({
        name: created.name,
      });
      expect(fetched.name).toEqual(created.name);
      expect(fetched.labels?.env).toEqual("test");
      expect(fetched.template?.template?.containers?.[0]?.image).toEqual(IMAGE);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            jobId: created.jobId,
            location: "us-central1",
            labels: { env: "prod", role: "migrate" },
            maxRetries: 1,
            timeout: "120s",
            volumes: [{ name: "scratch", emptyDir: { medium: "MEMORY", sizeLimit: "128Mi" } }],
            containers: [
              {
                image: IMAGE,
                env: [{ name: "STAGE", value: "prod" }],
                volumeMounts: [{ name: "scratch", mountPath: "/scratch" }],
              },
            ],
          });
        }),
      );

      expect(updated.name).toEqual(created.name);
      expect(updated.labels).toMatchObject({ env: "prod", role: "migrate" });
      expect(updated.maxRetries).toEqual(1);
      expect(updated.timeout).toEqual("120s");

      const refetched = yield* cloudrun.getProjectsLocationsJobs({
        name: created.name,
      });
      expect(refetched.labels?.env).toEqual("prod");
      expect(refetched.labels?.role).toEqual("migrate");
      expect(refetched.template?.template?.maxRetries).toEqual(1);
      expect(refetched.template?.template?.timeout).toEqual("120s");
      expect(refetched.template?.template?.volumes).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "scratch" })]),
      );
      expect(refetched.template?.template?.containers?.[0]?.volumeMounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "scratch", mountPath: "/scratch" }),
        ]),
      );
      expect(refetched.template?.template?.containers?.[0]?.env).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "STAGE", value: "prod" })]),
      );

      // Changing only a mount's subPath must still update the job.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            jobId: created.jobId,
            location: "us-central1",
            labels: { env: "prod", role: "migrate" },
            maxRetries: 1,
            timeout: "120s",
            volumes: [{ name: "scratch", emptyDir: { medium: "MEMORY", sizeLimit: "128Mi" } }],
            containers: [
              {
                image: IMAGE,
                env: [{ name: "STAGE", value: "prod" }],
                volumeMounts: [{ name: "scratch", mountPath: "/scratch", subPath: "tmp" }],
              },
            ],
          });
        }),
      );
      const subPathed = yield* cloudrun.getProjectsLocationsJobs({ name: created.name });
      expect(subPathed.template?.template?.containers?.[0]?.volumeMounts).toEqual([
        expect.objectContaining({ name: "scratch", mountPath: "/scratch", subPath: "tmp" }),
      ]);

      // `volumes: []` removes the volume along with its mount.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            jobId: created.jobId,
            location: "us-central1",
            labels: { env: "prod", role: "migrate" },
            maxRetries: 1,
            timeout: "120s",
            volumes: [],
            containers: [{ image: IMAGE, env: [{ name: "STAGE", value: "prod" }] }],
          });
        }),
      );
      const unmounted = yield* cloudrun.getProjectsLocationsJobs({ name: created.name });
      expect(unmounted.template?.template?.volumes ?? []).toEqual([]);
      expect(unmounted.template?.template?.containers?.[0]?.volumeMounts ?? []).toEqual([]);

      // `maxRetries: 0` is omitted by Cloud Run v2's proto3 JSON, so a forced
      // re-reconcile with `maxRetries: 0` must not PATCH the job again.
      const zeroRetries = (jobId: string) =>
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            jobId,
            location: "us-central1",
            labels: { env: "prod", role: "migrate" },
            maxRetries: 0,
            timeout: "120s",
            volumes: [],
            containers: [{ image: IMAGE, env: [{ name: "STAGE", value: "prod" }] }],
          });
        });
      const noRetries = yield* stack.deploy(zeroRetries(created.jobId));
      expect(noRetries.maxRetries).toEqual(0);
      const beforeForce = yield* cloudrun.getProjectsLocationsJobs({ name: created.name });
      yield* stack.deploy(zeroRetries(created.jobId), { force: true });
      const afterForce = yield* cloudrun.getProjectsLocationsJobs({ name: created.name });
      expect(afterForce.generation).toEqual(beforeForce.generation);

      // `image` alone is shorthand for `containers: [{ image }]`.
      yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.Run.Job("Migrate", {
            jobId: created.jobId,
            location: "us-central1",
            labels: { env: "prod", role: "migrate" },
            image: SHORTHAND_IMAGE,
          });
        }),
      );
      const shorthand = yield* cloudrun.getProjectsLocationsJobs({ name: created.name });
      expect(shorthand.template?.template?.containers?.[0]?.image).toEqual(SHORTHAND_IMAGE);

      yield* stack.destroy();

      const gone = yield* waitUntilGone(created.name);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 240_000 },
);

test.provider(
  "effect-native Job run writes a Storage object",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const out = yield* stack.deploy(
        Effect.gen(function* () {
          const job = yield* MarkerJob;
          const bucket = yield* MarkerBucket;
          return { name: job.name, bucket: bucket.bucketName };
        }),
      );

      yield* cloudrun.runProjectsLocationsJobs({ name: out.name });

      const execution = yield* cloudrun
        .listProjectsLocationsJobsExecutions({
          parent: out.name,
          pageSize: 10,
        })
        .pipe(
          Effect.map((page) => page.executions?.[0]),
          Effect.filterOrFail(
            (item): item is cloudrun.GoogleCloudRunV2Execution =>
              item !== undefined &&
              (item.completionTime ?? "").length > 0 &&
              (item.succeededCount ?? 0) >= 1,
            (item) =>
              new JobRunNotReady({
                reason: item?.completionTime ? `failed:${item.failedCount ?? 0}` : "pending",
              }),
          ),
          Effect.retry({
            while: (error): error is JobRunNotReady =>
              error._tag === "JobRunNotReady" && error.reason === "pending",
            // Cloud Run schedules a fresh execution slowly: even Google's
            // sample job takes ~2 minutes to start in the test project.
            schedule: Schedule.spaced("10 seconds"),
            times: 36,
          }),
        );
      expect((execution.succeededCount ?? 0) >= 1).toEqual(true);

      const object = yield* storage.getObjectsMetadata({
        bucket: out.bucket,
        object: MARKER_OBJECT,
      });
      expect(object.name).toEqual(MARKER_OBJECT);

      // The job staged the file in its in-memory volume and copied it into
      // the bucket through its Cloud Storage mount.
      const mounted = yield* storage.getObjectsMetadata({
        bucket: out.bucket,
        object: MOUNTED_OBJECT,
      });
      expect(mounted.size).toEqual(BigInt("staged in memory".length));

      // Running the job updates executionCount and latestCreatedExecution on
      // Cloud Run, which must not report the job as drifted.
      const drift = yield* Drift.detect({ name: stack.name, stage: stack.stage }).pipe(
        Effect.provide(stack.state),
      );
      expect(drift.resources.MarkerJob?.action).toEqual("unchanged");

      yield* stack.destroy();
      const gone = yield* waitUntilGone(out.name);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 540_000 },
);

test.provider(
  "a mount removed from the job's program is removed from the job",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const mounted = yield* stack.deploy(
        Effect.gen(function* () {
          const job = yield* MarkerJob;
          return { name: job.name };
        }),
      );
      const before = yield* cloudrun.getProjectsLocationsJobs({ name: mounted.name });
      expect(
        (before.template?.template?.containers?.[0]?.volumeMounts ?? [])
          .map((mount) => mount.mountPath)
          .sort(),
      ).toEqual([BUCKET_PATH, SCRATCH_PATH]);
      expect(before.template?.template?.volumes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ gcs: expect.objectContaining({ bucket: expect.any(String) }) }),
          expect.objectContaining({ emptyDir: expect.objectContaining({ medium: "MEMORY" }) }),
        ]),
      );

      yield* stack.deploy(
        Effect.gen(function* () {
          const job = yield* MarkerJobUnmounted;
          return { name: job.name };
        }),
      );
      const after = yield* cloudrun.getProjectsLocationsJobs({ name: mounted.name });
      expect(after.template?.template?.volumes ?? []).toEqual([]);
      expect(after.template?.template?.containers?.[0]?.volumeMounts ?? []).toEqual([]);

      yield* stack.destroy();
      const gone = yield* waitUntilGone(mounted.name);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 540_000 },
);

test.provider(
  "Effect-native Job updates when an imported module changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { created, updated } = yield* expectSourceChangeUpdates(stack, {
        fixture: new URL("./fixtures/source-change-job", import.meta.url),
        resource: "SourceChangeJob",
      });
      expect(updated.jobId).toBe(created.jobId);
      expect(updated.codeHash).not.toBe(created.codeHash);
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 600_000 },
);
