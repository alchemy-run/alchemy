import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** One page of the tenant's roles: its index, size and an optional name filter. */
export interface ListRolesRequest {
  /**
   * Page index, from 0.
   * @default 0
   */
  readonly page?: number;
  /**
   * Roles per page, at most 100.
   * @default 50
   */
  readonly perPage?: number;
  /** Only roles whose name contains this text (case-insensitive). */
  readonly nameFilter?: string;
}

/**
 * The callable {@link ListRoles} returns: one page of roles, and `items` for
 * every role page after page.
 */
export interface ListRolesClient {
  (request?: ListRolesRequest): Effect.Effect<auth0.Role[], auth0.GetRolesError, RuntimeContext>;
  /**
   * Every role of the tenant (matching `nameFilter`), requesting pages of
   * `perPage` as the stream is read.
   */
  readonly items: (
    request?: Omit<ListRolesRequest, "page">,
  ) => Stream.Stream<auth0.Role, auth0.GetRolesError, RuntimeContext>;
}

/**
 * List the tenant's roles at runtime. A tenant-level binding: call it with
 * no arguments to get a callable that returns one page, and whose `items`
 * streams every role.
 *
 * The host gets its own Machine to Machine application with the
 * `read:roles` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type, so the token reads every role.
 *
 * ### Listing roles
 * **Example:** Find roles by name
 * ```typescript
 * Effect.gen(function* () {
 *   const listRoles = yield* Auth0.ListRoles();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const roles = yield* listRoles({ nameFilter: "admin" });
 *       return yield* HttpServerResponse.json(roles.map((role) => role.name));
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListRolesHttp));
 * ```
 *
 * **Example:** Every role, page after page
 * ```typescript
 * const all = yield* listRoles.items({ perPage: 100 }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListRoles extends Binding.Service<
  ListRoles,
  "Auth0.ListRoles",
  () => Effect.Effect<ListRolesClient>
> {}

export const ListRoles = Binding.Service<ListRoles>("Auth0.ListRoles");
