import { organizationsList } from "@distilled.cloud/polar";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** The access token can see no organization (it was revoked or is a user token without one). */
export class NoPolarOrganization extends Data.TaggedError("NoPolarOrganization")<{
  readonly message: string;
}> {}

/**
 * The organization the credentials act on. An organization access token
 * sees exactly one organization, so the first one listed is it.
 */
export const currentOrganizationId = organizationsList.items({ limit: 1 }).pipe(
  Stream.runHead,
  Effect.flatMap((organization) =>
    organization._tag === "Some"
      ? Effect.succeed(organization.value.id)
      : Effect.fail(
          new NoPolarOrganization({
            message: "The Polar access token can't see any organization.",
          }),
        ),
  ),
);
