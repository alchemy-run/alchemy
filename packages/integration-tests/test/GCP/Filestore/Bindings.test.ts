import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import * as file from "@distilled.cloud/gcp/file_v1";
import * as cloudrun from "@distilled.cloud/gcp/run_v2";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { expectProbe } from "../bindingHost.ts";
import FilestoreBindingsHostUnmounted from "./fixtures/bindings-host-unmounted.ts";
import FilestoreBindingsHost, { Nfs, Nightly } from "./fixtures/bindings-host.ts";
import FilestoreMountJobUnmounted from "./fixtures/mount-job-unmounted.ts";
import FilestoreMountJob from "./fixtures/mount-job.ts";
import FilestoreSnapshotBindingsHost, { Snap, ZonalNfs } from "./fixtures/snapshot-host.ts";

const testOptions = { providers: GCP.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "FilestoreBindings");
const snapshotStack = Core.scratchStack(testOptions, "FilestoreSnapshotBindings");

// Filestore instances take 5–20 minutes to provision.
const runLifecycle = !!process.env.GCP_TEST_SLOW && !process.env.FAST;
// Snapshot-capable tiers draw on `EnterpriseStorageGibPerRegion`, which the
// testing project lacks (limit 0); InstancesSnapshot.test.ts pins the typed
// StorageQuotaExceeded rejection.
const runSnapshot = runLifecycle && !!process.env.GCP_TEST_FILESTORE_ENTERPRISE;

let jobName: string;

class ExecutionNotDone extends Data.TaggedError("ExecutionNotDone")<{}> {}

let hostName: string;
let baseUrl: string;
let hostAccount: string;
let instanceName: string;
let backupName: string;
let snapshotBaseUrl: string;
let snapshotHostAccount: string;
let snapshotName: string;

/**
 * Roles the host's service account holds on the project. Filestore has no
 * resource-level IAM, so its bindings grant `roles/file.viewer` there.
 */
const hostProjectRoles = (account: string) =>
  Effect.gen(function* () {
    const { project } = yield* GcpEnvironment.current;
    const policy = yield* resourcemanager.getIamPolicyProjects({
      options: { requestedPolicyVersion: 3 },
      resource: `projects/${project}`,
    });
    return (policy.bindings ?? [])
      .filter((binding) => (binding.members ?? []).includes(`serviceAccount:${account}`))
      .map((binding) => ({
        role: binding.role,
        condition: binding.condition?.expression,
      }));
  });

const expectedRoles = [{ role: "roles/file.viewer", condition: undefined }];

describe.skipIf(!runLifecycle)(
  "Filestore Bindings",
  {
    tags: ["provider:gcp", "provider:gcp:filestore", "provider:gcp:run", "live"],
    // The last case redeploys the shared host without its mount.
    sequential: true,
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const out = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const host = yield* FilestoreBindingsHost;
            const job = yield* FilestoreMountJob;
            const instance = yield* Nfs;
            const backup = yield* Nightly;
            return {
              uri: host.uri,
              host: host.name,
              job: job.name,
              serviceAccount: host.serviceAccount,
              instance: instance.name,
              backup: backup.name,
            };
          }),
        );
        baseUrl = out.uri!;
        hostName = out.host;
        jobName = out.job;
        hostAccount = out.serviceAccount!;
        instanceName = out.instance;
        backupName = out.backup;
      }),
      { timeout: 1_800_000 },
    );

    afterAll(sharedStack.destroy(), { timeout: 1_800_000 });

    describe("GetInstance", () => {
      test.provider(
        "reads the instance as the host's service account",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<file.Instance>(baseUrl, "getInstance");
            const direct = yield* file.getProjectsLocationsInstances({
              name: instanceName,
            });
            expect(out.name).toEqual(instanceName);
            expect(out.tier).toEqual(direct.tier);
            expect(out.fileShares?.[0]?.name).toEqual("share1");
            expect(yield* hostProjectRoles(hostAccount)).toEqual(expectedRoles);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("MountInstance", () => {
      test.provider(
        "mounts the file share over NFS, writable by the host",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<{ text: string }>(baseUrl, "mountInstance");
            expect(out.text).toEqual("written over NFS");

            // The host declares no networking: the mount gave it egress on
            // the instance's network and the sandbox NFS needs.
            const host = yield* cloudrun.getProjectsLocationsServices({ name: hostName });
            expect(host.template?.vpcAccess?.networkInterfaces?.[0]?.network).toContain("default");
            expect(host.template?.vpcAccess?.egress).toEqual("PRIVATE_RANGES_ONLY");
            expect(host.template?.executionEnvironment).toEqual("EXECUTION_ENVIRONMENT_GEN2");
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("GetBackup", () => {
      test.provider(
        "reads the backup as the host's service account",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<file.Backup>(baseUrl, "getBackup");
            const direct = yield* file.getProjectsLocationsBackups({
              name: backupName,
            });
            expect(out.name).toEqual(backupName);
            expect(out.sourceInstance).toEqual(direct.sourceInstance);
            expect(out.sourceFileShare).toEqual("share1");
            expect(yield* hostProjectRoles(hostAccount)).toEqual(expectedRoles);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("MountInstance on a Job", () => {
      test.provider(
        "a job's execution writes to the share over NFS",
        (_stack) =>
          Effect.gen(function* () {
            // The job declares no networking: the mount gave it egress.
            const job = yield* cloudrun.getProjectsLocationsJobs({ name: jobName });
            expect(job.template?.template?.vpcAccess?.networkInterfaces?.[0]?.network).toContain(
              "default",
            );

            const operation = yield* cloudrun.runProjectsLocationsJobs({ name: jobName });
            const execution = yield* cloudrun
              .getProjectsLocationsJobsExecutions({ name: String(operation.metadata?.name) })
              .pipe(
                Effect.filterOrFail(
                  (item) => (item.completionTime ?? "").length > 0,
                  () => new ExecutionNotDone(),
                ),
                Effect.retry({
                  while: (error) => error._tag === "ExecutionNotDone",
                  schedule: Schedule.spaced("10 seconds"),
                  times: 36,
                }),
              );
            expect(execution.succeededCount).toEqual(1);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });

    describe("MountInstance removed", () => {
      test.provider(
        "redeploying without the mount removes its volume and VPC egress",
        (_stack) =>
          Effect.gen(function* () {
            yield* sharedStack.deploy(
              Effect.gen(function* () {
                const host = yield* FilestoreBindingsHostUnmounted;
                yield* FilestoreMountJobUnmounted;
                return { uri: host.uri };
              }),
            );
            const host = yield* cloudrun.getProjectsLocationsServices({ name: hostName });
            expect(host.template?.vpcAccess?.networkInterfaces ?? []).toEqual([]);
            expect(host.template?.volumes ?? []).toEqual([]);
            expect(host.template?.containers?.[0]?.volumeMounts ?? []).toEqual([]);

            // A job keeps undeclared settings as they are, so it must drop
            // the egress its mount added by itself.
            const job = yield* cloudrun.getProjectsLocationsJobs({ name: jobName });
            expect(job.template?.template?.vpcAccess?.networkInterfaces ?? []).toEqual([]);
            expect(job.template?.template?.volumes ?? []).toEqual([]);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });
  },
);

describe.skipIf(!runSnapshot)(
  "Filestore Bindings (enterprise quota)",
  {
    tags: ["provider:gcp", "provider:gcp:filestore", "provider:gcp:run", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* snapshotStack.destroy();
        const out = yield* snapshotStack.deploy(
          Effect.gen(function* () {
            const host = yield* FilestoreSnapshotBindingsHost;
            yield* ZonalNfs;
            const snapshot = yield* Snap;
            return {
              uri: host.uri,
              serviceAccount: host.serviceAccount,
              snapshot: snapshot.name,
            };
          }),
        );
        snapshotBaseUrl = out.uri!;
        snapshotHostAccount = out.serviceAccount!;
        snapshotName = out.snapshot;
      }),
      { timeout: 1_800_000 },
    );

    afterAll(snapshotStack.destroy(), { timeout: 1_800_000 });

    describe("GetInstancesSnapshot", () => {
      test.provider(
        "reads the snapshot as the host's service account",
        (_stack) =>
          Effect.gen(function* () {
            const out = yield* expectProbe<file.Snapshot>(snapshotBaseUrl, "getInstancesSnapshot");
            const direct = yield* file.getProjectsLocationsInstancesSnapshots({
              name: snapshotName,
            });
            expect(out.name).toEqual(snapshotName);
            expect(out.createTime).toEqual(direct.createTime);
            expect(yield* hostProjectRoles(snapshotHostAccount)).toEqual(expectedRoles);
          }),
        {
          tags: ["provider:gcp", "provider:gcp:filestore", "live"],
          timeout: 600_000,
        },
      );
    });
  },
);
