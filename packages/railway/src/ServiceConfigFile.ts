import { Query } from "@distilled.cloud/core/query";
import { Railway, type ServiceInstanceUpdateInput } from "@distilled.cloud/railway";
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
  desired: string | null;
  observed: string | undefined;
}> {
  override get message() {
    const want = this.desired === null ? "unlinked" : JSON.stringify(this.desired);
    const where = this.observed === undefined ? "unset" : JSON.stringify(this.observed);
    return `Railway service ${this.serviceId} has configFile ${where} after requesting ${want}`;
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

/**
 * Desired change for `configFile`. `None` when the observed value already
 * matches `desired` (`null` matches `None`; a string matches `Some(desired)`).
 */
export const configFileChange = (
  desired: string | null,
  observed: Option.Option<string>,
): Option.Option<{ readonly configFile: string | null }> => {
  if (desired === null) {
    return Option.isNone(observed) ? Option.none() : Option.some({ configFile: null });
  }
  return Option.contains(observed, desired) ? Option.none() : Option.some({ configFile: desired });
};

interface ServiceTarget {
  readonly environmentId: string;
  readonly projectId: string;
  readonly serviceId: string;
}

const serviceInstanceUpdate = Query.fn(
  (args: { environmentId: string; serviceId: string; input: ServiceInstanceUpdateInput }) =>
    Railway.serviceInstanceUpdate(args),
);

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
 * Converge a service's linked config-as-code file (`configFile` /
 * `railwayConfigFile`), or read the current value when `configFile` is
 * omitted.
 *
 * Passing `null` unlinks any config file through `environmentPatchCommit`
 * (`configFile: null`, `skipDeploys: true`) and waits until the environment
 * config drops it. Passing a path writes `railwayConfigFile` through
 * `serviceInstanceUpdate` only when it differs from the observed value.
 */
export const syncServiceConfigFile = Effect.fn(function* (
  input: ServiceTarget & { readonly configFile: string | null | undefined },
) {
  if (input.configFile === undefined) {
    const configFile = yield* readServiceConfigFile(input);
    return { configFile, changed: false };
  }
  const desired = input.configFile;

  const committed = yield* withEnvironmentConfigLock(
    input.environmentId,
    readObserved(input).pipe(
      Effect.flatMap((observed) =>
        Option.match(configFileChange(desired, observed), {
          onNone: () => Effect.succeed(false),
          onSome: ({ configFile }) =>
            configFile === null
              ? environmentPatchCommit({
                  environmentId: input.environmentId,
                  commitMessage: "Unlink Railway service config file",
                  patch: { services: { [input.serviceId]: { configFile: null } } },
                  skipDeploys: true,
                }).pipe(Effect.as(true))
              : serviceInstanceUpdate({
                  environmentId: input.environmentId,
                  serviceId: input.serviceId,
                  input: { railwayConfigFile: configFile },
                }).pipe(Effect.as(true)),
        }),
      ),
    ),
  );
  if (!committed) return { configFile: desired ?? undefined, changed: false };

  const matches = (observed: Option.Option<string>) =>
    desired === null ? Option.isNone(observed) : Option.contains(observed, desired);
  const applied = yield* readObserved(input).pipe(
    Effect.repeat({
      until: matches,
      schedule: Schedule.spaced("1 second"),
      times: 10,
    }),
    Effect.filterOrFail(
      matches,
      (observed) =>
        new ServiceConfigFileNotApplied({
          serviceId: input.serviceId,
          environmentId: input.environmentId,
          desired,
          observed: Option.getOrUndefined(observed),
        }),
    ),
  );
  return { configFile: Option.getOrUndefined(applied), changed: true };
});
