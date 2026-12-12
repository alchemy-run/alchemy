import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import { makeTenantHttpBinding } from "./internal/BindingHttp.ts";
import {
  ListOrganizations,
  type ListOrganizationsClient,
  type ListOrganizationsRequest,
} from "./ListOrganizations.ts";

/** The organizations of a page, whichever shape Auth0 answered with. */
const organizationsOf = (page: auth0.GetOrganizationsResponse): auth0.Organization[] =>
  Array.isArray(page) ? page : [...(page.organizations ?? [])];

/**
 * {@link ListOrganizations} over the Management API (`GET /organizations`),
 * with the host's own Machine to Machine application.
 */
export const ListOrganizationsHttp = Layer.effect(
  ListOrganizations,
  Effect.gen(function* () {
    const bind = yield* makeTenantHttpBinding({
      tag: "Auth0.ListOrganizations",
      operation: auth0.getOrganizations,
      scopes: ["read:organizations"],
    });
    return Effect.fn(function* () {
      const getOrganizations = yield* bind();
      const list = (request?: ListOrganizationsRequest) =>
        getOrganizations({
          page: request?.page,
          per_page: request?.perPage,
          sort: request?.sort,
        }).pipe(Effect.map(organizationsOf));
      return Object.assign(list, {
        items: (request?: Omit<ListOrganizationsRequest, "page">) =>
          getOrganizations.items({
            per_page: request?.perPage,
            sort: request?.sort,
          }) as Stream.Stream<auth0.Organization, auth0.GetOrganizationsError>,
      }) satisfies ListOrganizationsClient;
    });
  }),
);
