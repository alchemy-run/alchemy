import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** One page of the tenant's organizations: its index and size. */
export interface ListOrganizationsRequest {
  /**
   * Page index, from 0.
   * @default 0
   */
  readonly page?: number;
  /**
   * Organizations per page, at most 100.
   * @default 50
   */
  readonly perPage?: number;
  /** Sort order, e.g. `name:1` (ascending) or `created_at:-1` (descending). */
  readonly sort?: string;
}

/**
 * The callable {@link ListOrganizations} returns: one page of organizations,
 * and `items` for every organization page after page.
 */
export interface ListOrganizationsClient {
  (
    request?: ListOrganizationsRequest,
  ): Effect.Effect<auth0.Organization[], auth0.GetOrganizationsError, RuntimeContext>;
  /**
   * Every organization of the tenant, requesting pages of `perPage` as the
   * stream is read. Offset paging reaches the first 1000 organizations.
   */
  readonly items: (
    request?: Omit<ListOrganizationsRequest, "page">,
  ) => Stream.Stream<auth0.Organization, auth0.GetOrganizationsError, RuntimeContext>;
}

/**
 * List the tenant's organizations at runtime. A tenant-level binding: call
 * it with no arguments to get a callable that returns one page, and whose
 * `items` streams every organization.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organizations` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type, so the token reads every
 * organization.
 *
 * ### Listing organizations
 * **Example:** One page of organizations
 * ```typescript
 * Effect.gen(function* () {
 *   const listOrganizations = yield* Auth0.ListOrganizations();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const page = yield* listOrganizations({ page: 0, perPage: 20, sort: "name:1" });
 *       return yield* HttpServerResponse.json(page.map((org) => org.name));
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListOrganizationsHttp));
 * ```
 *
 * **Example:** Every organization, page after page
 * ```typescript
 * const names = yield* listOrganizations.items({ perPage: 100 }).pipe(
 *   Stream.map((org) => org.name),
 *   Stream.runCollect,
 * );
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface ListOrganizations extends Binding.Service<
  ListOrganizations,
  "Auth0.ListOrganizations",
  () => Effect.Effect<ListOrganizationsClient>
> {}

export const ListOrganizations = Binding.Service<ListOrganizations>("Auth0.ListOrganizations");
