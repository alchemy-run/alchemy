import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import { Railway, type Environment as RailwayEnvironment } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/**
 * Environment queries shared by `Railway.Environment` and a forked
 * `Railway.Project`, which owns one environment of another stage's project.
 */
const environmentFields = <E>(env: Query<RailwayEnvironment, E>) => ({
  id: env.id,
  name: env.name,
  projectId: env.projectId,
  isEphemeral: env.isEphemeral,
  deletedAt: env.deletedAt,
});
export type CloudEnvironment = UnwrapPlan<ReturnType<typeof environmentFields>>;

export const isEnvironmentGone = (env: CloudEnvironment | undefined) =>
  env === undefined || env.deletedAt != null;

const readEnvironment = Query.fn((id: string, projectId?: string) =>
  environmentFields(Railway.environment({ id, ...(projectId !== undefined ? { projectId } : {}) })),
);

export const projectEnvironments = (projectId: string) =>
  Query.items(Railway.environments({ projectId, first: 50 }).pipe(Query.map(environmentFields)));

export const environmentCreate = Query.fn(
  (input: { name: string; projectId: string; ephemeral?: boolean; sourceEnvironmentId?: string }) =>
    environmentFields(Railway.environmentCreate({ input })),
);

export const environmentRename = Query.fn((id: string, name: string) =>
  environmentFields(Railway.environmentRename({ id, input: { name } })),
);

export const environmentDelete = Query.fn((id: string) => Railway.environmentDelete({ id }));

export const getEnvironmentById = (environmentId: string, projectId?: string) =>
  readEnvironment(environmentId, projectId).pipe(
    Effect.map((env) => (isEnvironmentGone(env) ? undefined : env)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

export const findEnvironmentByName = (projectId: string, name: string) =>
  projectEnvironments(projectId).pipe(
    Stream.filter((env) => !isEnvironmentGone(env) && env.name === name),
    Stream.take(1),
    Stream.runHead,
    Effect.map((option) => (option._tag === "Some" ? option.value : undefined)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );
