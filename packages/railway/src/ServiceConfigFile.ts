import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { environmentPatchCommit, readEnvironmentConfig } from "./GraphQL.ts";
import { withEnvironmentConfigLock } from "./transient.ts";

export class ServiceConfigFileNotApplied extends Data.TaggedError(
  "Railway.ServiceConfigFileNotApplied",
)<{
  serviceId: string;
  environmentId: string;
  observed: string;
}> {
  override get message() {
    return `Railway service ${this.serviceId} still has configFile ${JSON.stringify(this.observed)} after unlinking it`;
  }
}

/**
 * Outer environment config envelope. Sibling services stay `Unknown` so an
 * unrelated service in the environment cannot fail a single-service read.
 */
const EnvironmentServicesConfig = Schema.NullishOr(
  Schema.Struct({
    services: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.NullOr, Schema.optional),
  }),
);

/** The slice of one service's config that holds `configFile`. */
const ServiceConfigFileSlice = Schema.NullishOr(
  Schema.Struct({
    configFile: Schema.String.pipe(Schema.NullOr, Schema.optional),
  }),
);

/**
 * `configFile` (`railwayConfigFile`) for `serviceId` inside an environment
 * config. `None` when Railway has no linked config-as-code file. Fails with a
 * `SchemaError` when the config envelope or this service's slice does not have
 * the expected shape; unrelated sibling services are ignored.
 */
export const serviceConfigFile = (config: unknown, serviceId: string) =>
  Schema.decodeUnknownEffect(EnvironmentServicesConfig)(config).pipe(
    Effect.flatMap((decoded) =>
      Schema.decodeUnknownEffect(ServiceConfigFileSlice)(decoded?.services?.[serviceId]),
    ),
    Effect.map((service) => Option.fromNullishOr(service?.configFile)),
  );

interface ServiceTarget {
  readonly environmentId: string;
  readonly projectId: string;
  readonly serviceId: string;
}

const readObserved = (target: ServiceTarget) =>
  readEnvironmentConfig({
    id: target.environmentId,
    ...(target.projectId.length > 0 ? { projectId: target.projectId } : {}),
  }).pipe(
    Effect.flatMap((environment) => serviceConfigFile(environment.config, target.serviceId)),
    Effect.catchTag("RailwayNotFound", () => Effect.succeedNone),
  );

/**
 * Linked config-as-code file reported by the environment config, without
 * writing. `undefined` when Railway has no linked file or a non-string value.
 */
export const readServiceConfigFile = Effect.fn(function* (target: ServiceTarget) {
  if (target.environmentId.length === 0 || target.serviceId.length === 0) return undefined;
  // A malformed value reads as unknown so it cannot fail every plan.
  const observed = yield* readObserved(target).pipe(
    Effect.catchTag("SchemaError", () => Effect.succeedNone),
  );
  return Option.getOrUndefined(observed);
});

/**
 * Unlink a service's config-as-code file (`configFile` / `railwayConfigFile`)
 * when `configFile` is `null`, or read the current value when it is omitted.
 *
 * Unlinking goes through `environmentPatchCommit` (`configFile: null`,
 * `skipDeploys: true`), only when a file is linked, and waits until the
 * environment config drops it: Railway applies the patch a few seconds after
 * the mutation returns.
 */
export const syncServiceConfigFile = Effect.fn(function* (
  input: ServiceTarget & { readonly configFile: null | undefined },
) {
  if (input.configFile === undefined) {
    const configFile = yield* readServiceConfigFile(input);
    return { configFile, changed: false };
  }

  const committed = yield* withEnvironmentConfigLock(
    input.environmentId,
    readObserved(input).pipe(
      Effect.flatMap((observed) =>
        Option.isNone(observed)
          ? Effect.succeed(false)
          : environmentPatchCommit({
              environmentId: input.environmentId,
              commitMessage: "Unlink Railway service config file",
              patch: { services: { [input.serviceId]: { configFile: null } } },
              skipDeploys: true,
            }).pipe(Effect.as(true)),
      ),
    ),
  );
  if (!committed) return { configFile: undefined, changed: false };

  const remaining = yield* readObserved(input).pipe(
    Effect.repeat({
      until: (observed) => Option.isNone(observed),
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
  );
  if (Option.isSome(remaining)) {
    return yield* new ServiceConfigFileNotApplied({
      serviceId: input.serviceId,
      environmentId: input.environmentId,
      observed: remaining.value,
    });
  }
  return { configFile: undefined, changed: true };
});
