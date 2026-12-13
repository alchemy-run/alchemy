import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { environmentPatchCommit, readEnvironmentConfig } from "./GraphQL.ts";
import { withEnvironmentConfigLock } from "./transient.ts";

export class ServiceWaitForChecksNotApplied extends Data.TaggedError(
  "Railway.ServiceWaitForChecksNotApplied",
)<{
  serviceId: string;
  environmentId: string;
  desired: boolean;
}> {
  override get message() {
    return `Railway service ${this.serviceId} did not report source.checkSuites ${this.desired} after it was written`;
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

/** The slice of one service's config that holds `source.checkSuites`. */
const ServiceCheckSuitesConfig = Schema.NullishOr(
  Schema.Struct({
    source: Schema.Struct({
      checkSuites: Schema.Boolean.pipe(Schema.NullOr, Schema.optional),
    }).pipe(Schema.NullOr, Schema.optional),
  }),
);

/**
 * `source.checkSuites` ("Wait for CI") for `serviceId` inside an
 * environment config. Railway omits it while it is off, so an absent key
 * reads as `false`. Fails with a `SchemaError` when the config envelope or
 * this service's slice does not have the expected shape; unrelated sibling
 * services are ignored.
 */
export const serviceCheckSuites = (config: unknown, serviceId: string) =>
  Schema.decodeUnknownEffect(EnvironmentServicesConfig)(config).pipe(
    Effect.flatMap((decoded) =>
      Schema.decodeUnknownEffect(ServiceCheckSuitesConfig)(decoded?.services?.[serviceId]),
    ),
    Effect.map((service) => service?.source?.checkSuites === true),
  );

interface ServiceTarget {
  readonly environmentId: string;
  readonly projectId: string;
  readonly serviceId: string;
}

const readCheckSuites = (target: ServiceTarget) =>
  readEnvironmentConfig({
    id: target.environmentId,
    ...(target.projectId.length > 0 ? { projectId: target.projectId } : {}),
  }).pipe(
    Effect.flatMap((environment) => serviceCheckSuites(environment.config, target.serviceId)),
  );

/**
 * "Wait for CI" reported by the environment config, without writing.
 * `undefined` when the service or its config cannot be read.
 */
export const readServiceCheckSuites = (target: ServiceTarget) =>
  target.environmentId.length === 0 || target.serviceId.length === 0
    ? Effect.succeed(undefined)
    : readCheckSuites(target).pipe(
        Effect.catchTag(["RailwayNotFound", "SchemaError"], () => Effect.succeed(undefined)),
      );

/**
 * Converge "Wait for CI" on a GitHub-sourced service. Railway's own IaC and
 * CLI write `source.checkSuites` in the environment config, so this reads
 * that config, patches only when it differs from `waitForChecks`, and waits
 * until the config reports the new value. Omitting `waitForChecks` leaves
 * the setting alone. Returns the observed setting.
 */
export const syncCheckSuites = Effect.fn(function* (
  input: ServiceTarget & { readonly waitForChecks: boolean | undefined },
) {
  const desired = input.waitForChecks;
  if (desired === undefined) return yield* readServiceCheckSuites(input);
  const applied = (observed: boolean) => observed === desired;

  const committed = yield* withEnvironmentConfigLock(
    input.environmentId,
    readCheckSuites(input).pipe(
      Effect.flatMap((observed) =>
        applied(observed)
          ? Effect.succeed(false)
          : environmentPatchCommit({
              environmentId: input.environmentId,
              commitMessage: `Set Railway service wait for CI to ${desired}`,
              patch: { services: { [input.serviceId]: { source: { checkSuites: desired } } } },
              // This setting gates later deploys; flipping it must not start one.
              skipDeploys: true,
            }).pipe(Effect.as(true)),
      ),
    ),
  );
  if (!committed) return desired;

  yield* readCheckSuites(input).pipe(
    Effect.repeat({ until: applied, schedule: Schedule.spaced("1 second"), times: 10 }),
    Effect.filterOrFail(
      applied,
      () =>
        new ServiceWaitForChecksNotApplied({
          serviceId: input.serviceId,
          environmentId: input.environmentId,
          desired,
        }),
    ),
  );
  return desired;
});
