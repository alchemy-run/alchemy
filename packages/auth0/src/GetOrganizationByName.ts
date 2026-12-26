import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

/**
 * Find an organization of the tenant by its name at runtime, e.g. the
 * organization a request names in its subdomain. A tenant-level binding:
 * call it with no arguments to get a callable that takes the name. An
 * unknown name fails with the typed `OrganizationNotFound`.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organizations` scope on the Management API (see `Auth0Bindings`),
 * which reads every organization in the tenant: Auth0 scopes are tenant-wide
 * per object type.
 *
 * ### Finding an organization by name
 * **Example:** Resolve the organization a request names
 * ```typescript
 * Effect.gen(function* () {
 *   const getOrganizationByName = yield* Auth0.GetOrganizationByName();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const request = yield* HttpServerRequest;
 *       const name = new URL(request.url, "http://host").searchParams.get("org") ?? "";
 *       const org = yield* getOrganizationByName(name).pipe(
 *         Effect.catchTag("OrganizationNotFound", () => Effect.undefined),
 *       );
 *       return yield* HttpServerResponse.json({ id: org?.id });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetOrganizationByNameHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface GetOrganizationByName extends Binding.Service<
  GetOrganizationByName,
  "Auth0.GetOrganizationByName",
  () => Effect.Effect<
    (
      name: string,
    ) => Effect.Effect<
      auth0.GetOrganizationByNameResponseContent,
      auth0.GetNameByNameError,
      RuntimeContext
    >
  >
> {}

export const GetOrganizationByName = Binding.Service<GetOrganizationByName>(
  "Auth0.GetOrganizationByName",
);
