import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { isOwnedOrganization, ownedOrganizationIds } from "./internal/Organizations.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationClientGrantProps {
  /**
   * ID of the organization (`org_…`), e.g. an {@link Organization}'s
   * `organizationId`. Changing it replaces the association.
   */
  organizationId: string;
  /**
   * ID of the client grant (`cgr_…`) to associate, e.g. a
   * {@link ClientGrant}'s `clientGrantId`. The grant's `organizationUsage`
   * must be `allow` or `require`. Changing it replaces the association.
   */
  clientGrantId: string;
}

export interface OrganizationClientGrantAttributes {
  /** ID of the organization. */
  organizationId: string;
  /** ID of the associated client grant. */
  clientGrantId: string;
  /** Client ID of the application the grant authorizes. */
  clientId: string | undefined;
  /** Identifier (audience) of the API the grant gives access to. */
  audience: string | undefined;
  /** Scopes the grant allows, sorted. */
  scope: string[];
  /** Whether tokens issued through the grant may carry an organization. */
  organizationUsage: string | undefined;
}

export type OrganizationClientGrant = Resource<
  "Auth0.OrganizationClientGrant",
  OrganizationClientGrantProps,
  OrganizationClientGrantAttributes,
  never,
  Providers
>;

/**
 * Associates a client grant with an organization, so the grant's
 * application can request client-credentials tokens for that organization
 * (the token carries its `org_id`). A grant whose `allowAnyOrganization`
 * is `true` works with every organization and needs no association.
 *
 * The association has nothing to change: a new organization or grant
 * replaces it. The grant's `organizationUsage` must be `allow` or
 * `require`, otherwise Auth0 refuses the association
 * (`ClientGrantOrganizationUsageRequired`). An association belongs to its
 * organization: `alchemy nuke` lists it only on organizations Alchemy
 * created, and deleting the organization or the grant removes it.
 *
 * @see https://auth0.com/docs/manage-users/organizations/organizations-for-m2m-applications
 *
 * ### Associating a grant with an organization
 * **Example:** A service that requests tokens for one customer
 * ```typescript
 * const api = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }],
 * });
 * const worker = yield* Auth0.Client("Worker", {
 *   appType: "non_interactive",
 *   grantTypes: ["client_credentials"],
 * });
 * const grant = yield* Auth0.ClientGrant("WorkerReadsOrders", {
 *   clientId: worker.clientId,
 *   audience: api.identifier,
 *   scope: ["read:orders"],
 *   organizationUsage: "require",
 * });
 * const acme = yield* Auth0.Organization("Acme", { displayName: "Acme Corp" });
 * yield* Auth0.OrganizationClientGrant("AcmeWorker", {
 *   organizationId: acme.organizationId,
 *   clientGrantId: grant.clientGrantId,
 * });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const OrganizationClientGrant = Resource<OrganizationClientGrant>(
  "Auth0.OrganizationClientGrant",
);

type ObservedAssociation =
  | auth0.OrganizationClientGrant
  | auth0.AssociateOrganizationClientGrantResponseContent;

const PAGE_SIZE = 100;

const toAttrs = (
  organizationId: string,
  clientGrantId: string,
  grant: ObservedAssociation,
): OrganizationClientGrantAttributes => ({
  organizationId,
  clientGrantId,
  clientId: grant.client_id,
  audience: grant.audience,
  scope: [...(grant.scope ?? [])].sort(),
  organizationUsage: grant.organization_usage,
});

/** The organization's associated grants; `[]` when the organization is gone. */
const listAssociations = (organizationId: string) =>
  // Without `include_totals`, every page is a bare array of grants.
  auth0.getOrganizationClientGrants.items({ id: organizationId, per_page: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((grants) => Array.from(grants) as auth0.OrganizationClientGrant[]),
    Effect.catchTag("OrganizationNotFound", () =>
      Effect.succeed([] as auth0.OrganizationClientGrant[]),
    ),
  );

/** The association of this grant with this organization; `undefined` when there is none. */
const findAssociation = Effect.fn(function* (organizationId: string, clientGrantId: string) {
  const page = yield* auth0
    .getOrganizationClientGrants({ id: organizationId, grant_ids: [clientGrantId] })
    .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.undefined));
  if (page === undefined) return undefined;
  const grants = Array.isArray(page) ? page : (page.client_grants ?? []);
  return grants.find((grant) => grant.id === clientGrantId);
});

export const OrganizationClientGrantProvider = () =>
  Provider.succeed(OrganizationClientGrant, {
    stables: ["organizationId", "clientGrantId"],
    // An association is removed before its organization and its grant.
    nuke: { dependsOn: ["Auth0.Organization", "Auth0.ClientGrant"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // Nothing to update: a new organization or grant is a new association.
      // Both keep their IDs across updates, so an unresolved ID is a new one.
      if (
        !isResolved(news.organizationId) ||
        !isResolved(news.clientGrantId) ||
        news.organizationId !== olds.organizationId ||
        news.clientGrantId !== olds.clientGrantId
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const organizationId = output?.organizationId ?? olds?.organizationId;
      const clientGrantId = output?.clientGrantId ?? olds?.clientGrantId;
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: without both IDs there is nothing to find.
      if (typeof organizationId !== "string" || typeof clientGrantId !== "string") {
        return undefined;
      }
      const found = yield* findAssociation(organizationId, clientGrantId);
      if (found === undefined) return undefined;
      const attrs = toAttrs(organizationId, clientGrantId, found);
      if (output !== undefined) return attrs;
      // Found without state: ours only when its organization is.
      return (yield* isOwnedOrganization(organizationId)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const all: OrganizationClientGrantAttributes[] = [];
      for (const organizationId of yield* ownedOrganizationIds) {
        for (const grant of yield* listAssociations(organizationId)) {
          if (grant.id !== undefined) all.push(toAttrs(organizationId, grant.id, grant));
        }
      }
      return all;
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const { organizationId, clientGrantId } = news;

      // Observe: the association, if the organization already holds it.
      const observed = yield* findAssociation(organizationId, clientGrantId);
      if (observed !== undefined) return toAttrs(organizationId, clientGrantId, observed);

      // Ensure: associate. A concurrent association answers 409: observe it.
      const created = yield* auth0
        .createOrganizationClientGrants({ id: organizationId, grant_id: clientGrantId })
        .pipe(
          Effect.map((made) => made as ObservedAssociation),
          Effect.catchTag("OrganizationClientGrantAlreadyExists", (conflict) =>
            findAssociation(organizationId, clientGrantId).pipe(
              Effect.flatMap((found) =>
                found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
              ),
            ),
          ),
        );
      return toAttrs(organizationId, clientGrantId, created);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a grant that is not associated, and 404 when
      // the organization is already gone.
      yield* auth0
        .deleteClientGrantsByGrantId({ id: output.organizationId, grant_id: output.clientGrantId })
        .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.void));
    }),
  });
