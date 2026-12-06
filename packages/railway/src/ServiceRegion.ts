import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { withEnvironmentConfigLock } from "./transient.ts";

/**
 * `deploy.multiRegionConfig` on one service. `null` removes a region.
 * Railway ignores `ServiceInstance.region`; this map is the placement.
 */
export type RegionPlacement = Record<string, { readonly numReplicas?: number | null } | null>;

export class ServiceRegionNotApplied extends Data.TaggedError("Railway.ServiceRegionNotApplied")<{
  serviceId: string;
  environmentId: string;
  region: string;
  observed: string | undefined;
}> {
  override get message() {
    const where = this.observed ?? "no region";
    return `Railway service ${this.serviceId} is in ${where} after requesting ${this.region}`;
  }
}

/**
 * `replicas` was set without `region` on a service placed in several
 * regions, so there is no one region to run them in.
 */
export class ServiceReplicasNeedRegion extends Data.TaggedError(
  "Railway.ServiceReplicasNeedRegion",
)<{
  serviceId: string;
  regions: readonly string[];
}> {
  override get message() {
    return `Railway service ${this.serviceId} runs in ${this.regions.join(", ")}; set region to say where its replicas run`;
  }
}

class ServiceRegionPending extends Data.TaggedError("Railway.ServiceRegionPending")<{
  serviceId: string;
  region: string;
}> {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Replicas Railway is actually placing. Empty objects and nulls are absent. */
export const activeReplicaRegions = (
  placement: RegionPlacement,
): Array<{ region: string; replicas: number }> => {
  const active: Array<{ region: string; replicas: number }> = [];
  for (const [region, value] of Object.entries(placement)) {
    const replicas = value?.numReplicas;
    if (typeof replicas === "number" && replicas >= 1) {
      active.push({ region, replicas });
    }
  }
  return active;
};

/**
 * The service's region when exactly one region has replicas. Several
 * regions means there is no single region. An empty map falls back to
 * the legacy `ServiceInstance.region` field.
 */
export const observedRegion = (
  placement: RegionPlacement,
  legacy: string | null | undefined,
): string | undefined => {
  const active = activeReplicaRegions(placement);
  const only = active[0];
  if (active.length === 1 && only !== undefined) return only.region;
  if (active.length > 1) return undefined;
  return legacy != null && legacy.length > 0 ? legacy : undefined;
};

/**
 * Patch that leaves `desired` as the only region with replicas, running
 * `replicas` of them when set. `undefined` when that is already true.
 * Without `replicas`, an existing count on `desired` is kept; otherwise the
 * current replicas move with the service.
 */
export const regionPlacementPatch = (
  desired: string,
  placement: RegionPlacement,
  fallbackReplicas?: number,
  replicas?: number,
): Record<string, { numReplicas: number } | null> | undefined => {
  const active = activeReplicaRegions(placement);
  const only = active[0];
  if (
    active.length === 1 &&
    only !== undefined &&
    only.region === desired &&
    (replicas === undefined || only.replicas === replicas)
  ) {
    return undefined;
  }

  const current = active.find((row) => row.region === desired)?.replicas;
  const moved = active.reduce((sum, row) => sum + row.replicas, 0);
  const fallback =
    typeof fallbackReplicas === "number" && fallbackReplicas >= 1 ? fallbackReplicas : 1;
  const numReplicas = replicas ?? current ?? (moved > 0 ? moved : fallback);
  const patch: Record<string, { numReplicas: number } | null> = {
    [desired]: { numReplicas },
  };
  for (const region of Object.keys(placement)) {
    if (region !== desired) patch[region] = null;
  }
  return patch;
};

/** `deploy.multiRegionConfig` for `serviceId` inside an environment config. */
export const serviceRegionPlacement = (config: unknown, serviceId: string): RegionPlacement => {
  if (!isRecord(config)) return {};
  const services = config.services;
  if (!isRecord(services)) return {};
  const service = services[serviceId];
  if (!isRecord(service)) return {};
  const deploy = service.deploy;
  if (!isRecord(deploy)) return {};
  const multiRegionConfig = deploy.multiRegionConfig;
  if (!isRecord(multiRegionConfig)) return {};

  const placement: RegionPlacement = {};
  for (const [region, value] of Object.entries(multiRegionConfig)) {
    if (value === null) {
      placement[region] = null;
      continue;
    }
    if (!isRecord(value)) continue;
    const replicas = value.numReplicas;
    placement[region] = typeof replicas === "number" ? { numReplicas: replicas } : {};
  }
  return placement;
};

const readEnvironmentConfig = Query.fn((args: { id: string; projectId?: string }) => ({
  config: Railway.environment(args).config,
}));

const environmentPatchCommit = Query.fn(
  (args: { environmentId: string; commitMessage: string; patch: unknown }) =>
    Railway.environmentPatchCommit(args),
);

const readPlacement = (input: { environmentId: string; projectId: string; serviceId: string }) =>
  readEnvironmentConfig(
    input.projectId.length > 0
      ? { id: input.environmentId, projectId: input.projectId }
      : { id: input.environmentId },
  ).pipe(
    Effect.map((environment) => serviceRegionPlacement(environment.config, input.serviceId)),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed({} as RegionPlacement)),
  );

/** Region reported by the environment config, without writing. */
export const readServiceRegion = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  legacy?: string | null;
}) {
  if (input.environmentId.length === 0 || input.serviceId.length === 0) {
    return observedRegion({}, input.legacy);
  }
  const placement = yield* readPlacement(input);
  return observedRegion(placement, input.legacy);
});

/** Region and replica count reported by the environment config. */
export const readServicePlacement = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  legacy?: string | null;
}) {
  if (input.environmentId.length === 0 || input.serviceId.length === 0) {
    return { region: observedRegion({}, input.legacy), replicas: undefined };
  }
  const placement = yield* readPlacement(input);
  const active = activeReplicaRegions(placement);
  return {
    region: observedRegion(placement, input.legacy),
    replicas: active.length === 0 ? undefined : active.reduce((sum, row) => sum + row.replicas, 0),
  };
});

const waitUntilPlaced = (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  region: string;
  replicas?: number | undefined;
  legacy?: string | null;
}) => {
  const placed = (observed: { region: string | undefined; replicas: number | undefined }) =>
    observed.region === input.region &&
    (input.replicas === undefined || observed.replicas === input.replicas);
  return readServicePlacement(input).pipe(
    Effect.flatMap((observed) =>
      placed(observed)
        ? Effect.succeed(observed)
        : Effect.fail(
            new ServiceRegionPending({
              serviceId: input.serviceId,
              region: input.region,
            }),
          ),
    ),
    Effect.retry({
      while: (error) => error._tag === "Railway.ServiceRegionPending",
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
    Effect.catchTag("Railway.ServiceRegionPending", () =>
      readServicePlacement(input).pipe(
        Effect.flatMap((observed) =>
          placed(observed)
            ? Effect.succeed(observed)
            : Effect.fail(
                new ServiceRegionNotApplied({
                  serviceId: input.serviceId,
                  environmentId: input.environmentId,
                  region: input.region,
                  observed: observed.region,
                }),
              ),
        ),
      ),
    ),
  );
};

/**
 * Make `region` the only replica placement and run `replicas` there, or
 * read the current placement when both are omitted. `replicas` alone
 * scales the region the service already runs in. Replica moves go through
 * `environmentPatchCommit` (`services[id].deploy.multiRegionConfig`), the
 * same patch Railway's CLI applies for `railway scale`.
 */
export const syncServicePlacement = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  region: string | undefined;
  replicas?: number | undefined;
  legacy?: string | null;
  fallbackReplicas?: number | null;
}) {
  if (input.region === undefined && input.replicas === undefined) {
    return yield* readServicePlacement(input);
  }
  const patched = yield* withEnvironmentConfigLock(
    input.environmentId,
    Effect.gen(function* () {
      const placement = yield* readPlacement(input);
      const active = activeReplicaRegions(placement);
      const desired = input.region ?? observedRegion(placement, input.legacy);
      if (desired === undefined) {
        return yield* new ServiceReplicasNeedRegion({
          serviceId: input.serviceId,
          regions: active.map((row) => row.region),
        });
      }
      const patch = regionPlacementPatch(
        desired,
        placement,
        input.fallbackReplicas ?? undefined,
        input.replicas,
      );
      if (patch === undefined) return undefined;
      yield* environmentPatchCommit({
        environmentId: input.environmentId,
        commitMessage:
          input.replicas === undefined
            ? `Pin Railway service region to ${desired}`
            : `Run ${input.replicas} Railway replicas in ${desired}`,
        patch: {
          services: {
            [input.serviceId]: {
              deploy: { multiRegionConfig: patch },
            },
          },
        },
      });
      return desired;
    }),
  );
  if (patched === undefined) return yield* readServicePlacement(input);
  return yield* waitUntilPlaced({ ...input, region: patched });
});

/** {@link syncServicePlacement} for the region alone. */
export const syncServiceRegion = (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  region: string | undefined;
  legacy?: string | null;
  fallbackReplicas?: number | null;
}) => syncServicePlacement(input).pipe(Effect.map((placement) => placement.region));
