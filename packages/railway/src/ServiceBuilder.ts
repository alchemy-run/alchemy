import type { Builder } from "@distilled.cloud/railway";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { environmentPatchCommit, readEnvironmentConfig } from "./GraphQL.ts";
import { withEnvironmentConfigLock } from "./transient.ts";

/**
 * Builder Railway uses to build a service from source (`build.builder` in the
 * environment config). Includes `"DOCKERFILE"` in addition to the GraphQL
 * `Builder` enum values.
 */
export type ServiceBuilder = Builder | "DOCKERFILE";

export class ServiceBuilderNotApplied extends Data.TaggedError("Railway.ServiceBuilderNotApplied")<{
  serviceId: string;
  environmentId: string;
  desired: ServiceBuilder;
  observed: string | undefined;
}> {
  override get message() {
    const where = this.observed === undefined ? "unset" : this.observed;
    return `Railway service ${this.serviceId} has build.builder ${where} after requesting ${this.desired}`;
  }
}

export class ServiceBuilderConflict extends Data.TaggedError("Railway.ServiceBuilderConflict")<{
  builder: ServiceBuilder;
  dockerfilePath: string;
  message: string;
}> {}

/**
 * Fail when `builder` names a builder other than `DOCKERFILE` while the
 * service also sets a Dockerfile path (`dockerfilePath`, or the one a local
 * `context` uploads with). Railway builds with the Dockerfile whenever
 * `build.dockerfilePath` is set, so the requested builder could never apply.
 */
export const validateServiceBuilder = (input: {
  readonly builder: ServiceBuilder | undefined;
  readonly dockerfilePath: string | undefined;
  readonly context: boolean;
}): Effect.Effect<void, ServiceBuilderConflict> => {
  if (input.builder === undefined || input.builder === "DOCKERFILE") return Effect.void;
  if (input.dockerfilePath === undefined && !input.context) return Effect.void;
  const dockerfilePath = input.dockerfilePath ?? "Dockerfile";
  return Effect.fail(
    new ServiceBuilderConflict({
      builder: input.builder,
      dockerfilePath,
      message: input.context
        ? `Railway.Service \`builder: "${input.builder}"\` cannot build a local \`context\`, which Railway builds from its Dockerfile. Omit \`builder\` or set it to "DOCKERFILE".`
        : `Railway.Service \`dockerfilePath\` builds with the Dockerfile and cannot be combined with \`builder: "${input.builder}"\`. Omit \`dockerfilePath\` or set \`builder: "DOCKERFILE"\`.`,
    }),
  );
};

/**
 * Outer environment config envelope. Sibling services stay `Unknown` so an
 * unrelated service in the environment cannot fail a single-service read.
 */
const EnvironmentServicesConfig = Schema.NullishOr(
  Schema.Struct({
    services: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.NullOr, Schema.optional),
  }),
);

/** The slice of one service's config that holds `build.builder` and `build.dockerfilePath`. */
const ServiceBuilderConfig = Schema.NullishOr(
  Schema.Struct({
    build: Schema.Struct({
      builder: Schema.String.pipe(Schema.NullOr, Schema.optional),
      dockerfilePath: Schema.String.pipe(Schema.NullOr, Schema.optional),
    }).pipe(Schema.NullOr, Schema.optional),
  }),
);

interface ObservedBuildConfig {
  readonly builder: Option.Option<string>;
  readonly dockerfilePath: string | undefined;
}

const serviceBuildConfig = (config: unknown, serviceId: string) =>
  Schema.decodeUnknownEffect(EnvironmentServicesConfig)(config).pipe(
    Effect.flatMap((decoded) =>
      Schema.decodeUnknownEffect(ServiceBuilderConfig)(decoded?.services?.[serviceId]),
    ),
    Effect.map((service): ObservedBuildConfig => ({
      builder: Option.fromNullishOr(service?.build?.builder),
      dockerfilePath: service?.build?.dockerfilePath ?? undefined,
    })),
  );

/**
 * `build.builder` for `serviceId` inside an environment config. `None` when
 * Railway has not stored a value (the platform default). Fails with a
 * `SchemaError` when the config envelope or this service's slice does not have
 * the expected shape; unrelated sibling services are ignored.
 */
export const serviceBuilder = (config: unknown, serviceId: string) =>
  serviceBuildConfig(config, serviceId).pipe(Effect.map((build) => build.builder));

/**
 * Patch that converges `build.builder` to `desired`. `None` when the observed
 * value already matches.
 *
 * Railway activates `DOCKERFILE` mode only when `build.dockerfilePath` is set
 * (and keeps `DOCKERFILE` mode active while `build.dockerfilePath` remains
 * set), so switching into `DOCKERFILE` supplies `dockerfilePath` (defaulting
 * to `"Dockerfile"`) and switching away clears `dockerfilePath` unless one was
 * explicitly requested.
 */
export const builderPatch = (
  desired: ServiceBuilder,
  observed: Option.Option<string>,
  options?: {
    readonly dockerfilePath?: string | null | undefined;
    readonly observedDockerfilePath?: string | undefined;
  },
): Option.Option<{ readonly builder: ServiceBuilder; readonly dockerfilePath?: string | null }> => {
  if (Option.contains(observed, desired)) return Option.none();
  if (desired === "DOCKERFILE") {
    const dockerfilePath =
      options?.dockerfilePath ?? options?.observedDockerfilePath ?? "Dockerfile";
    return Option.some({ builder: desired, dockerfilePath });
  }
  const clearDockerfilePath =
    (Option.contains(observed, "DOCKERFILE") || options?.observedDockerfilePath !== undefined) &&
    options?.dockerfilePath === undefined;
  return Option.some({
    builder: desired,
    ...(clearDockerfilePath ? { dockerfilePath: null } : {}),
  });
};

interface ServiceTarget {
  readonly environmentId: string;
  readonly projectId: string;
  readonly serviceId: string;
}

const emptyBuildConfig: ObservedBuildConfig = {
  builder: Option.none(),
  dockerfilePath: undefined,
};

const readObservedBuild = (target: ServiceTarget) =>
  readEnvironmentConfig({
    id: target.environmentId,
    ...(target.projectId.length > 0 ? { projectId: target.projectId } : {}),
  }).pipe(
    Effect.flatMap((environment) => serviceBuildConfig(environment.config, target.serviceId)),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed(emptyBuildConfig)),
  );

const readObserved = (target: ServiceTarget) =>
  readObservedBuild(target).pipe(Effect.map((build) => build.builder));

/**
 * Builder reported by the environment config, without writing. `undefined`
 * when Railway has stored no value or one that is not a string.
 */
export const readServiceBuilder = Effect.fn(function* (target: ServiceTarget) {
  if (target.environmentId.length === 0 || target.serviceId.length === 0) return undefined;
  // A malformed value reads as unknown so it cannot fail every plan.
  const observed = yield* readObserved(target).pipe(
    Effect.catchTag("SchemaError", () => Effect.succeedNone),
  );
  return Option.getOrUndefined(observed);
});

/**
 * Set `build.builder` to `builder`, or read the current value when `builder`
 * is omitted. Writes go through `environmentPatchCommit` (`services[id].build`)
 * because Railway's GraphQL `Builder` enum omits `DOCKERFILE`, and wait until
 * the environment config reports the requested builder.
 */
export const syncServiceBuilder = Effect.fn(function* (
  input: ServiceTarget & {
    readonly builder: ServiceBuilder | undefined;
    readonly dockerfilePath?: string | null | undefined;
  },
) {
  if (input.builder === undefined) {
    const builder = yield* readServiceBuilder(input);
    return { builder, changed: false };
  }
  const desired = input.builder;

  const committed = yield* withEnvironmentConfigLock(
    input.environmentId,
    readObservedBuild(input).pipe(
      Effect.flatMap((observed) =>
        Option.match(
          builderPatch(desired, observed.builder, {
            dockerfilePath: input.dockerfilePath,
            observedDockerfilePath: observed.dockerfilePath,
          }),
          {
            onNone: () => Effect.succeed(false),
            onSome: (build) =>
              environmentPatchCommit({
                environmentId: input.environmentId,
                commitMessage: `Set Railway service builder to ${desired}`,
                patch: { services: { [input.serviceId]: { build } } },
                skipDeploys: true,
              }).pipe(Effect.as(true)),
          },
        ),
      ),
    ),
  );
  if (!committed) return { builder: desired, changed: false };

  const matches = (observed: Option.Option<string>) => Option.contains(observed, desired);
  const applied = yield* readObserved(input).pipe(
    Effect.repeat({
      until: matches,
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
    Effect.filterOrFail(
      matches,
      (observed) =>
        new ServiceBuilderNotApplied({
          serviceId: input.serviceId,
          environmentId: input.environmentId,
          desired,
          observed: Option.getOrUndefined(observed),
        }),
    ),
  );
  return { builder: Option.getOrUndefined(applied), changed: true };
});
