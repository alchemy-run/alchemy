import * as modules from "@distilled.cloud/auth0/unstable/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { isOwnedOrganization, ownedOrganizationIds } from "./internal/Organizations.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationClientProps {
  /**
   * ID of the organization (`org_…`), e.g. an {@link Organization}'s
   * `organizationId`. Changing it replaces the association.
   */
  organizationId: string;
  /**
   * Client ID of the application, e.g. a {@link Client}'s `clientId`.
   * Changing it replaces the association.
   */
  clientId: string;
  /**
   * Whether the organization's members may use the application. Updates in
   * place.
   * @default true
   */
  useForMemberAccess?: boolean;
}

export interface OrganizationClientAttributes {
  /** ID of the organization. */
  organizationId: string;
  /** Client ID of the application. */
  clientId: string;
  /** Whether the organization's members may use the application. */
  useForMemberAccess: boolean;
  /** Name of the application. */
  name: string | undefined;
  /** Type of the application (`spa`, `regular_web`, `non_interactive`…). */
  appType: string | undefined;
}

export type OrganizationClient = Resource<
  "Auth0.OrganizationClient",
  OrganizationClientProps,
  OrganizationClientAttributes,
  never,
  Providers
>;

/**
 * Associates an application with an organization (Auth0's organization app
 * access, Early Access): the applications an organization may use, and
 * whether its members may use each one. Auth0 enforces the list for an
 * organization whose app entitlement is active.
 *
 * `useForMemberAccess` updates in place; a new organization or application
 * replaces the association. An association belongs to its organization:
 * `alchemy nuke` lists it only on organizations Alchemy created, and
 * deleting the organization removes it.
 *
 * Early Access: the Management API may refuse it on tenants without the
 * feature.
 *
 * ### Associating an application with an organization
 * **Example:** Let a customer's members use the dashboard
 * ```typescript
 * const dashboard = yield* Auth0.Client("Dashboard", {
 *   appType: "spa",
 *   callbacks: ["https://app.example.com/callback"],
 * });
 * const acme = yield* Auth0.Organization("Acme", { displayName: "Acme Corp" });
 * yield* Auth0.OrganizationClient("AcmeDashboard", {
 *   organizationId: acme.organizationId,
 *   clientId: dashboard.clientId,
 * });
 * ```
 *
 * **Example:** Associate an application without member access
 * ```typescript
 * yield* Auth0.OrganizationClient("AcmeBackOffice", {
 *   organizationId: acme.organizationId,
 *   clientId: backOffice.clientId,
 *   useForMemberAccess: false,
 * });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const OrganizationClient = Resource<OrganizationClient>("Auth0.OrganizationClient");

type ObservedClient = modules.OrganizationClient | modules.UpdateOrganizationClientResponseContent;

const PAGE_SIZE = 100;

const toAttrs = (organizationId: string, client: ObservedClient): OrganizationClientAttributes => ({
  organizationId,
  clientId: client.client_id,
  useForMemberAccess: client.use_for_member_access,
  name: client.client?.name,
  appType: client.client?.app_type,
});

/** The association; `undefined` when it or the organization is gone. */
const getAssociation = (organizationId: string, clientId: string) =>
  modules.getOrganizationClient({ id: organizationId, client_id: clientId }).pipe(
    Effect.map((client) => client as ObservedClient),
    Effect.catchTag(["OrganizationClientNotFound", "OrganizationNotFound"], () => Effect.undefined),
  );

/** The organization's associated applications; `[]` when the organization is gone. */
const listAssociations = (organizationId: string) =>
  modules.getOrganizationClients.items({ id: organizationId, take: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((clients) => Array.from(clients) as modules.OrganizationClient[]),
    Effect.catchTag("OrganizationNotFound", () =>
      Effect.succeed([] as modules.OrganizationClient[]),
    ),
  );

export const OrganizationClientProvider = () =>
  Provider.succeed(OrganizationClient, {
    stables: ["organizationId", "clientId"],
    // An association is removed before its organization and its application.
    nuke: { dependsOn: ["Auth0.Organization", "Auth0.Client"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // Both keep their IDs across updates: an unresolved ID is a new parent.
      if (
        !isResolved(news.organizationId) ||
        !isResolved(news.clientId) ||
        news.organizationId !== olds.organizationId ||
        news.clientId !== olds.clientId
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const organizationId = output?.organizationId ?? olds?.organizationId;
      const clientId = output?.clientId ?? olds?.clientId;
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: without both IDs there is nothing to find.
      if (typeof organizationId !== "string" || typeof clientId !== "string") return undefined;
      const found = yield* getAssociation(organizationId, clientId);
      if (found === undefined) return undefined;
      const attrs = toAttrs(organizationId, found);
      if (output !== undefined) return attrs;
      // Found without state: ours only when its organization is.
      return (yield* isOwnedOrganization(organizationId)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const all: OrganizationClientAttributes[] = [];
      for (const organizationId of yield* ownedOrganizationIds) {
        for (const client of yield* listAssociations(organizationId)) {
          all.push(toAttrs(organizationId, client));
        }
      }
      return all;
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const { organizationId, clientId } = news;
      const useForMemberAccess = news.useForMemberAccess ?? true;

      // Observe: the association, if the organization already holds it.
      let observed = yield* getAssociation(organizationId, clientId);

      // Ensure: associate with the setting. A concurrent association
      // answers 409: observe it.
      if (observed === undefined) {
        observed = yield* modules
          .createOrganizationClient({
            id: organizationId,
            clients: [{ client_id: clientId, use_for_member_access: useForMemberAccess }],
          })
          .pipe(
            Effect.flatMap((created) => {
              const made = created.find((client) => client.client_id === clientId);
              return made !== undefined
                ? Effect.succeed(made as ObservedClient)
                : getAssociation(organizationId, clientId);
            }),
            Effect.catchTag("OrganizationClientAlreadyExists", (conflict) =>
              getAssociation(organizationId, clientId).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }
      if (observed === undefined) {
        // Created but not readable yet: the create answered what Auth0 holds.
        return {
          organizationId,
          clientId,
          useForMemberAccess,
          name: undefined,
          appType: undefined,
        };
      }

      // Sync: PATCH the setting only when it differs.
      if (observed.use_for_member_access !== useForMemberAccess) {
        const updated = yield* modules.updateOrganizationClient({
          id: organizationId,
          client_id: clientId,
          use_for_member_access: useForMemberAccess,
        });
        observed = { ...updated, client: updated.client ?? observed.client };
      }
      return toAttrs(organizationId, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for an application that is not associated, and 404
      // when the organization is already gone.
      yield* modules
        .deleteOrganizationClients({ id: output.organizationId, clients: [output.clientId] })
        .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.void));
    }),
  });
