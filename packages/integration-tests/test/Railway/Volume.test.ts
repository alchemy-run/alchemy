import * as Railway from "@alchemy.run/railway";
import { waitOutVolumeCreateThrottle } from "@alchemy.run/railway/transient";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwayApi } from "@distilled.cloud/railway";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { withSuitePartition } from "./fixtures/suite-env.ts";
import VolumeApi, { Data, MARKER, MARKER_FILE, VOLUME_PATH } from "./fixtures/volume-api.ts";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { fileProject } from "./suiteProject.ts";
import { waitUntilVolumeGone } from "./waitUntilVolumeGone.ts";

const railwayProviders = Railway.providers();
const { test } = Test.make({ limit: railwayApi, providers: railwayProviders });
const { sharedPartition } = fileProject(railwayProviders, "RailwayVolumeProject");

const readVolumeInstance = Query.fn((id: string) => {
  const instance = RailwayApi.volumeInstance({ id });
  return {
    id: instance.id,
    volumeId: instance.volumeId,
    mountPath: instance.mountPath,
    environmentId: instance.environmentId,
    volume: { name: instance.volume.name, projectId: instance.volume.projectId },
    serviceId: instance.serviceId,
  };
});

const createForeignVolume = Query.fn(
  (input: { projectId: string; environmentId: string; mountPath: string }) => {
    const volume = RailwayApi.volumeCreate({ input });
    return { id: volume.id, name: volume.name };
  },
);

const renameForeignVolume = Query.fn((volumeId: string, name: string) => ({
  id: RailwayApi.volumeUpdate({ volumeId, input: { name } }).id,
}));

const listEnvironmentVolumes = (projectId: string, environmentId: string) =>
  Query.items(
    RailwayApi.environment({ id: environmentId, projectId })
      .volumeInstances({ first: 50 })
      .pipe(
        Query.map((instance) => ({
          volumeId: instance.volumeId,
          volume: { name: instance.volume.name },
        })),
      ),
  ).pipe(
    Stream.runCollect,
    Effect.map((rows) => Array.from(rows)),
  );

const deleteForeignVolume = Query.fn((volumeId: string) => RailwayApi.volumeDelete({ volumeId }));

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "create, update, list, and delete a volume",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const volume = yield* Railway.Volume("Data", {
            project,
            environment,
            mountPath: "/data",
          });
          return { project, environment, volume };
        }),
      );
      yield* expectFound(
        Railway.Volume.lookup({
          projectId: created.volume.projectId,
          environmentId: created.volume.environmentId,
          volumeId: created.volume.volumeId,
        }),
        created.volume,
      );

      expect(created.volume.volumeId).toEqual(expect.any(String));
      expect(created.volume.volumeId.length).toBeGreaterThan(0);
      expect(created.volume.volumeInstanceId).toEqual(expect.any(String));
      expect(created.volume.volumeInstanceId.length).toBeGreaterThan(0);
      expect(created.volume.projectId).toEqual(created.project.projectId);
      expect(created.volume.environmentId).toEqual(created.environment.environmentId);
      expect(created.volume.mountPath).toEqual("/data");
      expect(created.volume.serviceId).toBeUndefined();
      expect(created.volume.name).toEqual(expect.any(String));
      expect(created.volume.name.length).toBeGreaterThan(0);
      expect(created.volume.name.length).toBeLessThanOrEqual(32);
      expect(created.volume.name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(created.volume.sizeMB).toEqual(expect.any(Number));
      expect(created.volume.createdAt).toEqual(expect.any(String));

      const fetched = yield* readVolumeInstance(created.volume.volumeInstanceId);
      expect(fetched.id).toEqual(created.volume.volumeInstanceId);
      expect(fetched.volumeId).toEqual(created.volume.volumeId);
      expect(fetched.mountPath).toEqual("/data");
      expect(fetched.environmentId).toEqual(created.volume.environmentId);
      expect(fetched.volume.name).toEqual(created.volume.name);
      expect(fetched.volume.projectId).toEqual(created.volume.projectId);
      expect(fetched.serviceId).toBeNull();

      const provider = yield* Provider.findProvider(Railway.Volume);
      const listed = yield* provider.list();
      const found = listed.find((volume) => volume.volumeId === created.volume.volumeId);
      expect(found).toBeDefined();
      expect(found?.volumeInstanceId).toEqual(created.volume.volumeInstanceId);
      expect(found?.mountPath).toEqual("/data");
      expect(found?.name).toEqual(created.volume.name);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const volume = yield* Railway.Volume("Data", {
            project,
            environment,
            mountPath: "/app/data",
          });
          return { project, environment, volume };
        }),
      );

      expect(updated.volume.volumeId).toEqual(created.volume.volumeId);
      expect(updated.volume.volumeInstanceId).toEqual(created.volume.volumeInstanceId);
      expect(updated.volume.projectId).toEqual(created.volume.projectId);
      expect(updated.volume.environmentId).toEqual(created.volume.environmentId);
      expect(updated.volume.mountPath).toEqual("/app/data");
      expect(updated.volume.name).toEqual(created.volume.name);

      const fetchedUpdate = yield* readVolumeInstance(updated.volume.volumeInstanceId);
      expect(fetchedUpdate.id).toEqual(updated.volume.volumeInstanceId);
      expect(fetchedUpdate.mountPath).toEqual("/app/data");
      expect(fetchedUpdate.volume.name).toEqual(updated.volume.name);

      // Keep the generated shape so the renamed volume stays per-stage and
      // reclaimable by nuke.
      const nextName =
        created.volume.name.slice(0, -1) + (created.volume.name.endsWith("z") ? "y" : "z");

      const renamed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const volume = yield* Railway.Volume("Data", {
            project,
            environment,
            name: nextName,
            mountPath: "/app/data",
          });
          return { project, environment, volume };
        }),
      );

      expect(renamed.volume.name).toEqual(nextName);
      expect(renamed.volume.volumeId).toEqual(created.volume.volumeId);
      expect(renamed.volume.volumeInstanceId).toEqual(created.volume.volumeInstanceId);
      expect(renamed.volume.createdAt).toEqual(created.volume.createdAt);
      expect(renamed.volume.mountPath).toEqual("/app/data");

      const fetchedRename = yield* readVolumeInstance(renamed.volume.volumeInstanceId);
      expect(fetchedRename.id).toEqual(created.volume.volumeInstanceId);
      expect(fetchedRename.volumeId).toEqual(created.volume.volumeId);
      expect(fetchedRename.volume.name).toEqual(nextName);
      expect(fetchedRename.mountPath).toEqual("/app/data");

      // Dropping `name` keeps the current name rather than regenerating one.
      const unnamed = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const volume = yield* Railway.Volume("Data", {
            project,
            environment,
            mountPath: "/app/data",
          });
          return { project, environment, volume };
        }),
      );

      expect(unnamed.volume.name).toEqual(nextName);
      expect(unnamed.volume.volumeId).toEqual(created.volume.volumeId);
      const fetchedUnnamed = yield* readVolumeInstance(unnamed.volume.volumeInstanceId);
      expect(fetchedUnnamed.volume.name).toEqual(nextName);

      yield* stack.destroy();

      const gone = yield* waitUntilVolumeGone(created.volume.volumeInstanceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:volume",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider(
  "refuse a second volume on a service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          const api = yield* Railway.Service("Api", {
            project,
            environment,
            image: "hashicorp/http-echo",
            port: 5678,
          });
          const data = yield* Railway.Volume("Data", {
            project,
            environment,
            mountPath: "/data",
            service: api,
          });
          return { project, environment, api, data };
        }),
      );

      const result = yield* Effect.result(
        stack.deploy(
          Effect.gen(function* () {
            const { project, environment } = yield* sharedPartition;
            const api = yield* Railway.Service("Api", {
              project,
              environment,
              image: "hashicorp/http-echo",
              port: 5678,
            });
            const data = yield* Railway.Volume("Data", {
              project,
              environment,
              mountPath: "/data",
              service: api,
            });
            const cache = yield* Railway.Volume("Cache", {
              project,
              environment,
              mountPath: "/cache",
              service: api,
            });
            return { project, environment, api, data, cache };
          }),
        ),
      );

      expect(created.data.serviceId).toEqual(created.api.serviceId);
      expect(Result.isFailure(result)).toEqual(true);
      if (Result.isFailure(result)) {
        expect(result.failure._tag).toEqual("Railway.MultipleVolumes");
      }

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:volume",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider(
  "MountVolume attaches a disk to a hosted Service",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const data = yield* Data;
          const api = yield* VolumeApi;
          return { data, api };
        }).pipe(withSuitePartition(sharedPartition)),
      );

      expect(created.data.volumeId.length).toBeGreaterThan(0);
      // Volume is created disconnected; MountVolume attaches it from
      // the Service. Resource attrs are not refreshed after that bind.
      expect(created.data.serviceId).toBeUndefined();
      expect(created.data.mountPath).toEqual(VOLUME_PATH);
      expect(created.api.url).toEqual(expect.any(String));
      expect(created.api.url).toContain("up.railway.app");

      const fetched = yield* readVolumeInstance(created.data.volumeInstanceId);
      expect(fetched.serviceId).toEqual(created.api.serviceId);
      expect(fetched.mountPath).toEqual(VOLUME_PATH);
      expect(fetched.volumeId).toEqual(created.data.volumeId);

      const client = yield* HttpClient.HttpClient;
      const health = yield* client.get(`${created.api.url}/health`).pipe(
        Effect.flatMap((res) =>
          res.status === 200
            ? Effect.succeed(res)
            : Effect.fail(new Error(`health returned ${res.status}`)),
        ),
        Effect.retry({ schedule: Schedule.spaced("4 seconds"), times: 10 }),
      );
      expect(health.status).toEqual(200);

      const put = yield* client.execute(
        HttpClientRequest.put(`${created.api.url}/${MARKER_FILE}`).pipe(
          HttpClientRequest.bodyText(MARKER),
        ),
      );
      expect(put.status).toEqual(204);

      const got = yield* client.get(`${created.api.url}/${MARKER_FILE}`);
      expect(got.status).toEqual(200);
      expect(yield* got.text).toEqual(MARKER);

      yield* stack.destroy();

      const gone = yield* waitUntilVolumeGone(created.data.volumeInstanceId);
      expect(gone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:mountvolume",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:volume",
      "live",
    ],
    timeout: 120_000,
  },
);

test.provider(
  "adopt an existing volume by volumeId without renaming it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { environment } = yield* sharedPartition;
      const foreign = yield* waitOutVolumeCreateThrottle(
        createForeignVolume({
          projectId: environment.projectId,
          environmentId: environment.environmentId,
          mountPath: "/initial",
        }),
      );
      yield* Effect.addFinalizer(() => deleteForeignVolume(foreign.id).pipe(Effect.ignore));
      const foreignName = `foreign-vol-${environment.environmentId.slice(0, 8)}`;
      yield* renameForeignVolume(foreign.id, foreignName);
      // Railway materializes the volume instance asynchronously after volumeCreate.
      const listed = yield* listEnvironmentVolumes(
        environment.projectId,
        environment.environmentId,
      ).pipe(
        Effect.map((rows) => rows.find((row) => row.volumeId === foreign.id)),
        Effect.repeat({
          until: (row) => row !== undefined && row.volume.name === foreignName,
          schedule: Schedule.spaced("4 seconds"),
          times: 10,
        }),
      );
      expect(listed?.volume.name).toEqual(foreignName);

      const program = Effect.gen(function* () {
        const { project, environment } = yield* sharedPartition;
        const volume = yield* Railway.Volume("Adopted", {
          project,
          environment,
          volumeId: foreign.id,
          mountPath: "/app/data",
        });
        return { volume };
      });

      const adopted = yield* stack.deploy(program);
      expect(adopted.volume.volumeId).toEqual(foreign.id);
      expect(adopted.volume.name).toEqual(foreignName);
      expect(adopted.volume.mountPath).toEqual("/app/data");

      const fetched = yield* readVolumeInstance(adopted.volume.volumeInstanceId);
      expect(fetched.volumeId).toEqual(foreign.id);
      expect(fetched.volume.name).toEqual(foreignName);
      expect(fetched.mountPath).toEqual("/app/data");

      // Redeploying is a no-op.
      expect((yield* stack.plan(program)).resources.Adopted?.action).toEqual("noop");

      // A pinned volume can't move region: the plan fails instead of
      // replacing (and deleting) the adopted volume.
      const otherRegion = adopted.volume.region === "us-west2" ? "us-east4" : "us-west2";
      const moved = yield* Effect.result(
        stack.deploy(
          Effect.gen(function* () {
            const { project, environment } = yield* sharedPartition;
            const volume = yield* Railway.Volume("Adopted", {
              project,
              environment,
              volumeId: foreign.id,
              mountPath: "/app/data",
              region: otherRegion,
            });
            return { volume };
          }),
        ),
      );
      expect(Result.isFailure(moved)).toEqual(true);
      if (Result.isFailure(moved)) {
        expect(moved.failure._tag).toEqual("Railway.AdoptedVolumeMismatch");
      }
      expect((yield* readVolumeInstance(adopted.volume.volumeInstanceId)).volumeId).toEqual(
        foreign.id,
      );

      // Changing the pin to another volume fails at plan instead of swapping
      // (and deleting) the adopted volume.
      const swapped = yield* Effect.result(
        stack.plan(
          Effect.gen(function* () {
            const { project, environment } = yield* sharedPartition;
            const volume = yield* Railway.Volume("Adopted", {
              project,
              environment,
              volumeId: "00000000-0000-0000-0000-000000000000",
              mountPath: "/app/data",
            });
            return { volume };
          }),
        ),
      );
      expect(Result.isFailure(swapped)).toEqual(true);
      if (Result.isFailure(swapped)) {
        expect(swapped.failure._tag).toEqual("Railway.VolumeIdChanged");
      }

      // Adopting a volumeId that does not exist fails instead of creating one.
      const missing = yield* Effect.result(
        stack.deploy(
          Effect.gen(function* () {
            const { project, environment } = yield* sharedPartition;
            const volume = yield* Railway.Volume("Adopted", {
              project,
              environment,
              volumeId: foreign.id,
              mountPath: "/app/data",
            });
            const absent = yield* Railway.Volume("Missing", {
              project,
              environment,
              volumeId: "00000000-0000-0000-0000-000000000000",
              mountPath: "/missing",
            });
            return { volume, absent };
          }),
        ),
      );
      expect(Result.isFailure(missing)).toEqual(true);
      if (Result.isFailure(missing)) {
        expect(missing.failure._tag).toEqual("Railway.AdoptedVolumeNotFound");
      }

      // Destroy deletes the adopted volume.
      yield* stack.destroy();
      expect(yield* waitUntilVolumeGone(adopted.volume.volumeInstanceId)).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:volume",
      "live",
    ],
    timeout: 120_000,
  },
);
