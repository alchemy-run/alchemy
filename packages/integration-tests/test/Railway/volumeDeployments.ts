import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const readVolumeCreatedAt = Query.fn((id: string) => ({
  createdAt: Railway.volumeInstance({ id }).createdAt,
}));

const readDeployments = (projectId: string, environmentId: string, serviceId: string) =>
  Query.items(
    Railway.deployments({ input: { projectId, environmentId, serviceId }, first: 20 }).pipe(
      Query.map((deployment) => ({
        id: deployment.id,
        status: deployment.status,
        createdAt: deployment.createdAt,
      })),
    ),
  ).pipe(Stream.runCollect);

/** The deployments a database's service has started since its volume was created. */
export const volumeDeployments = (db: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  volumeInstanceId: string;
}) =>
  Effect.gen(function* () {
    const volume = yield* readVolumeCreatedAt(db.volumeInstanceId);
    const deployments = yield* readDeployments(db.projectId, db.environmentId, db.serviceId);
    return deployments.filter(
      (deployment) => Date.parse(deployment.createdAt) >= Date.parse(volume.createdAt),
    );
  });
