import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import { makeTenantHttpBinding } from "./internal/BindingHttp.ts";
import { ListRoles, type ListRolesClient, type ListRolesRequest } from "./ListRoles.ts";

/** The roles of a page, whichever shape Auth0 answered with. */
const rolesOf = (page: auth0.GetRolesResponse): auth0.Role[] =>
  Array.isArray(page) ? page : [...(page.roles ?? [])];

/**
 * {@link ListRoles} over the Management API (`GET /roles`), with the host's
 * own Machine to Machine application.
 */
export const ListRolesHttp = Layer.effect(
  ListRoles,
  Effect.gen(function* () {
    const bind = yield* makeTenantHttpBinding({
      tag: "Auth0.ListRoles",
      operation: auth0.getRoles,
      scopes: ["read:roles"],
    });
    return Effect.fn(function* () {
      const getRoles = yield* bind();
      const list = (request?: ListRolesRequest) =>
        getRoles({
          page: request?.page,
          per_page: request?.perPage,
          name_filter: request?.nameFilter,
        }).pipe(Effect.map(rolesOf));
      return Object.assign(list, {
        items: (request?: Omit<ListRolesRequest, "page">) =>
          getRoles.items({
            per_page: request?.perPage,
            name_filter: request?.nameFilter,
          }) as Stream.Stream<auth0.Role, auth0.GetRolesError>,
      }) satisfies ListRolesClient;
    });
  }),
);
