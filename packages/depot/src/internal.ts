import { createPhysicalName } from "alchemy/PhysicalName";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

export class DepotUnexpectedResponse extends Data.TaggedError("DepotUnexpectedResponse")<{
  readonly operation: string;
}> {
  override get message() {
    return `Depot returned no resource for ${this.operation}.`;
  }
}

export const requireResource = <A>(
  resource: A | undefined,
  operation: string,
): Effect.Effect<A, DepotUnexpectedResponse> =>
  resource === undefined
    ? Effect.fail(new DepotUnexpectedResponse({ operation }))
    : Effect.succeed(resource);

export const tokenSecret = (secret: string | Redacted.Redacted<string>, operation: string) => {
  const value = typeof secret === "string" ? Redacted.make(secret) : secret;
  return requireResource(Redacted.value(value) ? value : undefined, operation);
};

export const physicalName = (id: string) =>
  createPhysicalName({ id, maxLength: 56, lowercase: true }).pipe(
    Effect.map((name) => `alchemy-${name}`),
  );

export class ProviderConflict extends Data.TaggedError("DepotProviderConflict")<{
  readonly resource: string;
  readonly reason?: string;
}> {
  override get message() {
    return this.reason ?? `A Depot ${this.resource} already exists at the requested identity.`;
  }
}

export const occupiedReplacement = (resource: string) =>
  new ProviderConflict({
    resource,
    reason: `A Depot ${resource} already exists at the replacement destination. Deploy with a resolved destination to adopt it without deleting the current resource first.`,
  });

export class DepotResourceNotReady extends Data.TaggedError("DepotResourceNotReady")<{
  readonly id: string;
  readonly status?: string;
}> {
  override get message() {
    return `Depot resource ${this.id} is in state ${this.status ?? "unknown"}.`;
  }
}

export const waitForReady = <A, E, R>(
  read: Effect.Effect<A | undefined, E, R>,
  id: string,
  state: (value: A) => string | undefined,
  ready: (value: A) => boolean,
  failed: (value: A) => boolean,
) =>
  read.pipe(
    Effect.repeat({
      until: (value) => value !== undefined && (ready(value) || failed(value)),
      times: 8,
      schedule: Schedule.spaced("5 seconds"),
    }),
    Effect.flatMap((value) =>
      value !== undefined && ready(value)
        ? Effect.succeed(value)
        : Effect.fail(
            new DepotResourceNotReady({
              id,
              status: value === undefined ? undefined : state(value),
            }),
          ),
    ),
  );
