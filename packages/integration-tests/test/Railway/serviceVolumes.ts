import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/**
 * The project's volumes a service has a live instance of, each with the
 * environments of its live instances, sorted. Railway caps a project at 100
 * volumes, counting volumes rather than instances.
 */
export const serviceVolumes = (projectId: string, serviceId: string) =>
  Stream.runCollect(
    Query.items(
      Railway.project({ id: projectId })
        .volumes({ first: 50 })
        .pipe(
          Query.map((volume) => ({
            volumeId: volume.id,
            instances: volume.volumeInstances({ first: 50 }).pipe(
              Query.map((instance) => ({
                environmentId: instance.environmentId,
                serviceId: instance.serviceId,
                deletedAt: instance.deletedAt,
                isPendingDeletion: instance.isPendingDeletion,
              })),
            ),
          })),
        ),
    ),
  ).pipe(
    Effect.map((volumes) =>
      Array.from(volumes)
        .map((volume) => ({
          volumeId: volume.volumeId,
          environmentIds: volume.instances
            .filter(
              (instance) =>
                instance.serviceId === serviceId &&
                instance.deletedAt === null &&
                !instance.isPendingDeletion,
            )
            .map((instance) => instance.environmentId)
            .sort(),
        }))
        .filter((volume) => volume.environmentIds.length > 0),
    ),
  );
