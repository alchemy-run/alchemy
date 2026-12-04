import { Query } from "@distilled.cloud/core/query";
import { Railway } from "@distilled.cloud/railway";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { withEnvironmentConfigLock } from "./transient.ts";

/**
 * Resource limits of each replica of a service: Railway's *Resource
 * Limits* setting (`deploy.limitOverride.containers`).
 */
export interface ServiceLimits {
  /** vCPUs each replica may use. */
  readonly cpu?: number;
  /** Memory each replica may use, in bytes. */
  readonly memoryBytes?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `deploy.limitOverride.containers` for `serviceId` inside an environment config. */
export const serviceLimitsOf = (config: unknown, serviceId: string): ServiceLimits | undefined => {
  if (!isRecord(config)) return undefined;
  const services = config.services;
  if (!isRecord(services)) return undefined;
  const service = services[serviceId];
  if (!isRecord(service)) return undefined;
  const deploy = service.deploy;
  if (!isRecord(deploy)) return undefined;
  const limitOverride = deploy.limitOverride;
  if (!isRecord(limitOverride)) return undefined;
  const containers = limitOverride.containers;
  if (!isRecord(containers)) return undefined;
  const cpu = typeof containers.cpu === "number" ? containers.cpu : undefined;
  const memoryBytes =
    typeof containers.memoryBytes === "number" ? containers.memoryBytes : undefined;
  if (cpu === undefined && memoryBytes === undefined) return undefined;
  return {
    ...(cpu !== undefined ? { cpu } : {}),
    ...(memoryBytes !== undefined ? { memoryBytes } : {}),
  };
};

/**
 * The `containers` patch that sets `desired`, or `undefined` when the
 * observed limits already match. A limit left out of `desired` is left as
 * it is.
 */
export const serviceLimitsPatch = (
  desired: ServiceLimits,
  observed: ServiceLimits | undefined,
): ServiceLimits | undefined => {
  const patch: { cpu?: number; memoryBytes?: number } = {};
  if (desired.cpu !== undefined && desired.cpu !== observed?.cpu) patch.cpu = desired.cpu;
  if (desired.memoryBytes !== undefined && desired.memoryBytes !== observed?.memoryBytes) {
    patch.memoryBytes = desired.memoryBytes;
  }
  return Object.keys(patch).length === 0 ? undefined : patch;
};

const readEnvironmentConfig = Query.fn((args: { id: string; projectId?: string }) => ({
  config: Railway.environment(args).config,
}));

const environmentPatchCommit = Query.fn(
  (args: { environmentId: string; commitMessage: string; patch: unknown }) =>
    Railway.environmentPatchCommit(args),
);

const readLimits = (input: { environmentId: string; projectId: string; serviceId: string }) =>
  readEnvironmentConfig(
    input.projectId.length > 0
      ? { id: input.environmentId, projectId: input.projectId }
      : { id: input.environmentId },
  ).pipe(
    Effect.map((environment) => serviceLimitsOf(environment.config, input.serviceId)),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed(undefined)),
  );

/** Limits reported by the environment config, without writing. */
export const readServiceLimits = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
}) {
  if (input.environmentId.length === 0 || input.serviceId.length === 0) return undefined;
  return yield* readLimits(input);
});

/**
 * Set the service's limits, or read them when `limits` is omitted. The
 * patch goes through `environmentPatchCommit`, which redeploys the service
 * on its own.
 */
export const syncServiceLimits = Effect.fn(function* (input: {
  environmentId: string;
  projectId: string;
  serviceId: string;
  limits: ServiceLimits | undefined;
}) {
  const desired = input.limits;
  if (desired === undefined) return yield* readServiceLimits(input);
  const patched = yield* withEnvironmentConfigLock(
    input.environmentId,
    Effect.gen(function* () {
      const observed = yield* readLimits(input);
      const patch = serviceLimitsPatch(desired, observed);
      if (patch === undefined) return false;
      yield* environmentPatchCommit({
        environmentId: input.environmentId,
        commitMessage: "Set Railway service resource limits",
        patch: {
          services: {
            [input.serviceId]: { deploy: { limitOverride: { containers: patch } } },
          },
        },
      });
      return true;
    }),
  );
  if (!patched) return yield* readServiceLimits(input);
  // The environment config shows a commit a moment after it lands.
  return yield* readServiceLimits(input).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (observed) => serviceLimitsPatch(desired, observed) === undefined,
      times: 15,
    }),
  );
});
