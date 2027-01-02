import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isAlchemyManaged, organizationMetadataKeys } from "../Ownership.ts";

/**
 * IDs of the organizations Alchemy created (they carry its metadata
 * markers). An organization's sub-resources (client grant associations,
 * discovery domains, client associations) are owned through it, so their
 * `list` walks only these.
 */
// Without `include_totals`, every page is a bare array of organizations.
export const ownedOrganizationIds = auth0.getOrganizations.items({ per_page: 50 }).pipe(
  Stream.runCollect,
  Effect.map((organizations) =>
    (Array.from(organizations) as auth0.Organization[])
      .filter(
        (organization) =>
          organization.id !== undefined &&
          isAlchemyManaged(organization.metadata, organizationMetadataKeys),
      )
      .map((organization) => organization.id!),
  ),
);

/**
 * Whether the organization carries Alchemy's markers. A sub-resource found
 * without state is Alchemy's only when its organization is.
 */
export const isOwnedOrganization = Effect.fn(function* (organizationId: string) {
  const organization = yield* auth0
    .getOrganization({ id: organizationId })
    .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.undefined));
  return (
    organization !== undefined && isAlchemyManaged(organization.metadata, organizationMetadataKeys)
  );
});
