import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Organization } from "./Organization.ts";

/**
 * Read one {@link Organization} at runtime: its name, display name,
 * branding and metadata. Bind it to the organization; the returned callable
 * injects the organization's ID.
 *
 * The host gets its own Machine to Machine application with the
 * `read:organizations` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token can read every
 * organization in the tenant, not only the bound one. The binding only
 * calls for the bound one.
 *
 * ### Reading an organization
 * **Example:** Read the bound organization from a Worker
 * ```typescript
 * const Customers = yield* Auth0.Organization("Customers", { displayName: "Customers" });
 *
 * Effect.gen(function* () {
 *   const getOrganization = yield* Auth0.GetOrganization(Customers);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const org = yield* getOrganization();
 *       return yield* HttpServerResponse.json({ name: org.name, displayName: org.display_name });
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetOrganizationHttp));
 * ```
 *
 * @binding
 * @product Organizations
 */
export interface GetOrganization extends Binding.Service<
  GetOrganization,
  "Auth0.GetOrganization",
  (
    organization: Organization,
  ) => Effect.Effect<
    () => Effect.Effect<
      auth0.GetOrganizationResponseContent,
      auth0.GetOrganizationError,
      RuntimeContext
    >
  >
> {}

export const GetOrganization = Binding.Service<GetOrganization>("Auth0.GetOrganization");
