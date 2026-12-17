import * as Railway from "@alchemy.run/railway";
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
import VolumeApi, { Data, MARKER, MARKER_FILE, VOLUME_PATH } from "./fixtures/volume-api.ts";
import { railwayApi } from "./limit.ts";
import { expectFound } from "./lookup.ts";
import { serviceVolumes } from "./serviceVolumes.ts";
import { suitePartition } from "./suiteProject.ts";
import { waitUntilVolumeGone } from "./waitUntilVolumeGone.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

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

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "create, update, list, and delete a volume",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* suitePartition;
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
          const { project, environment } = yield* suitePartition;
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
          const { project, environment } = yield* suitePartition;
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
          const { project, environment } = yield* suitePartition;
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
          const { project, environment } = yield* suitePartition;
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
            const { project, environment } = yield* suitePartition;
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
  "a service's environments share one volume, each with an instance",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const prodOnly = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const api = yield* Railway.Service("Api", {
          project,
          environment,
          image: "hashicorp/http-echo",
          port: 5678,
          publicDomain: false,
        });
        const data = yield* Railway.Volume("Data", {
          project,
          environment,
          mountPath: "/data",
          service: api,
        });
        return { project, api, data };
      });
      const first = yield* stack.deploy(prodOnly);
      expect(yield* serviceVolumes(first.project.projectId, first.api.serviceId)).toEqual([
        { volumeId: first.data.volumeId, environmentIds: [first.data.environmentId] },
      ]);

      // Railway caps a project at 100 volumes: staging gets an instance of
      // production's volume, not a volume of its own.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, api, data } = yield* prodOnly;
          const staging = yield* Railway.Environment("Staging", { project });
          const stagingApi = yield* Railway.Service("StagingApi", {
            project,
            environment: staging,
            name: api.name,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          const stagingData = yield* Railway.Volume("StagingData", {
            project,
            environment: staging,
            mountPath: "/data",
            service: stagingApi,
          });
          return { project, api, data, stagingApi, stagingData };
        }),
      );
      expect(created.stagingApi.serviceId).toEqual(created.api.serviceId);
      expect(created.data.volumeId).toEqual(first.data.volumeId);
      expect(created.stagingData.volumeId).toEqual(created.data.volumeId);
      expect(created.stagingData.volumeInstanceId).not.toEqual(created.data.volumeInstanceId);
      expect(created.stagingData.serviceId).toEqual(created.api.serviceId);
      // The shared volume keeps production's name.
      expect(created.stagingData.name).toEqual(created.data.name);
      expect(yield* serviceVolumes(created.project.projectId, created.api.serviceId)).toEqual([
        {
          volumeId: created.data.volumeId,
          environmentIds: [created.data.environmentId, created.stagingData.environmentId].sort(),
        },
      ]);

      // Dropping staging's Volume removes only its instance.
      yield* stack.deploy(
        Effect.gen(function* () {
          const result = yield* prodOnly;
          const staging = yield* Railway.Environment("Staging", { project: result.project });
          yield* Railway.Service("StagingApi", {
            project: result.project,
            environment: staging,
            name: result.api.name,
            image: "hashicorp/http-echo",
            port: 5678,
            publicDomain: false,
          });
          return result;
        }),
      );
      expect(yield* serviceVolumes(created.project.projectId, created.api.serviceId)).toEqual([
        { volumeId: created.data.volumeId, environmentIds: [created.data.environmentId] },
      ]);
      const prodVolume = yield* readVolumeInstance(created.data.volumeInstanceId);
      expect(prodVolume.volume.name).toEqual(created.data.name);

      yield* stack.destroy();
      expect(yield* waitUntilVolumeGone(created.data.volumeInstanceId)).toEqual("gone");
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
    timeout: 420_000,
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
        }),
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
