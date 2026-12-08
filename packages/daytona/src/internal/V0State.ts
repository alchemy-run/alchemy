import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/**
 * The stack's state holds a resource an earlier `@alchemy.run/daytona` deployed
 * through Daytona's v0 API, under the type id this provider now uses. Reading
 * its attributes as this provider's would act on the wrong objects.
 */
export class V0StateFound extends Data.TaggedError("Daytona.V0StateFound")<{
  readonly resourceType: string;
}> {
  override get message() {
    return `This stack's state holds a ${this.resourceType} deployed by an earlier @alchemy.run/daytona, which used Daytona's v0 API. Destroy it with that version, or remove it from the state, before deploying with this one.`;
  }
}

/**
 * Fail with {@link V0StateFound} when `output` was written by the v0 provider:
 * it lacks `marker`, an attribute every current row of `resourceType` has.
 */
export const rejectV0State = (resourceType: string, output: object | undefined, marker: string) =>
  output !== undefined && !(marker in output)
    ? Effect.fail(new V0StateFound({ resourceType }))
    : Effect.void;
