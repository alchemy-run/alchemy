import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { isOwnedOrganization, ownedOrganizationIds } from "./internal/Organizations.ts";
import type { Providers } from "./Providers.ts";

/** Whether the organization's ownership of a discovery domain is verified. */
export type OrganizationDiscoveryDomainStatus = auth0.OrganizationDiscoveryDomainStatus;

export interface OrganizationDiscoveryDomainProps {
  /**
   * ID of the organization (`org_…`), e.g. an {@link Organization}'s
   * `organizationId`. Changing it replaces the discovery domain.
   */
  organizationId: string;
  /**
   * The email domain, e.g. `acme.com`. Auth0 stores it lowercased. Changing
   * it replaces the discovery domain.
   */
  domain: string;
  /**
   * Whether the organization's ownership of the domain is `verified` or
   * `pending`. Auth0 verifies a domain when the TXT record in
   * `verificationTxt` is published at `verificationHost`; setting
   * `verified` here marks it verified without that check, for a domain you
   * have proven yours some other way. When it is left out, the status is
   * left as it is (`pending` on a new domain).
   */
  status?: OrganizationDiscoveryDomainStatus;
  /**
   * Whether users who enter an email address at this domain on the login
   * page are routed to the organization (home realm discovery). Only a
   * verified domain routes users.
   * @default true
   */
  useForOrganizationDiscovery?: boolean;
}

export interface OrganizationDiscoveryDomainAttributes {
  /** ID of the organization. */
  organizationId: string;
  /** ID of the discovery domain (`ord_…`). */
  discoveryDomainId: string;
  /** The email domain, lowercased. */
  domain: string;
  /** Whether the organization's ownership of the domain is verified. */
  status: OrganizationDiscoveryDomainStatus;
  /** Whether the domain routes users to the organization. */
  useForOrganizationDiscovery: boolean;
  /** Value of the DNS TXT record that proves ownership of the domain. */
  verificationTxt: string;
  /** Name of the DNS TXT record to create (`_ss-verification.<org>.<domain>`). */
  verificationHost: string;
}

export type OrganizationDiscoveryDomain = Resource<
  "Auth0.OrganizationDiscoveryDomain",
  OrganizationDiscoveryDomainProps,
  OrganizationDiscoveryDomainAttributes,
  never,
  Providers
>;

/**
 * An email domain that routes users to an organization: a user who types
 * `jane@acme.com` on the login page is sent to the organization that holds
 * `acme.com` as a verified discovery domain (home realm discovery).
 *
 * Auth0 verifies the domain when the TXT record it asks for is published:
 * create a TXT record named `verificationHost` with the value
 * `verificationTxt`, for example with a DNS resource in the same stack. A
 * new domain stays `pending` until then; `status: "verified"` marks it
 * verified without the DNS check.
 *
 * The status and `useForOrganizationDiscovery` update in place; a new
 * organization or domain replaces the discovery domain. A domain can belong
 * to several organizations. A discovery domain belongs to its
 * organization: `alchemy nuke` lists it only on organizations Alchemy
 * created, and deleting the organization removes it.
 *
 * @see https://auth0.com/docs/manage-users/organizations/configure-organizations/organization-discovery
 *
 * ### Adding a discovery domain
 * **Example:** Route a customer's employees to its organization
 * ```typescript
 * const acme = yield* Auth0.Organization("Acme", { displayName: "Acme Corp" });
 * const domain = yield* Auth0.OrganizationDiscoveryDomain("AcmeDomain", {
 *   organizationId: acme.organizationId,
 *   domain: "acme.com",
 * });
 * // Publish a TXT record named domain.verificationHost with the value
 * // domain.verificationTxt, and Auth0 verifies the domain.
 * ```
 *
 * ### Verified domains
 * **Example:** Mark a domain you already own as verified
 * ```typescript
 * yield* Auth0.OrganizationDiscoveryDomain("AcmeDomain", {
 *   organizationId: acme.organizationId,
 *   domain: "acme.com",
 *   status: "verified",
 * });
 * ```
 *
 * **Example:** Keep a domain without routing users through it
 * ```typescript
 * yield* Auth0.OrganizationDiscoveryDomain("AcmeLegacyDomain", {
 *   organizationId: acme.organizationId,
 *   domain: "acme-legacy.com",
 *   useForOrganizationDiscovery: false,
 * });
 * ```
 *
 * @resource
 * @product Organizations
 */
export const OrganizationDiscoveryDomain = Resource<OrganizationDiscoveryDomain>(
  "Auth0.OrganizationDiscoveryDomain",
);

type ObservedDomain =
  | auth0.OrganizationDiscoveryDomain
  | auth0.GetOrganizationDiscoveryDomainResponseContent
  | auth0.GetOrganizationDiscoveryDomainByNameResponseContent
  | auth0.CreateOrganizationDiscoveryDomainResponseContent
  | auth0.UpdateOrganizationDiscoveryDomainResponseContent;

/** The settings that update in place, in the Management API's field names. */
interface DomainSettings {
  status?: OrganizationDiscoveryDomainStatus;
  use_for_organization_discovery?: boolean;
}

const PAGE_SIZE = 50;

const normalize = (domain: string): string => domain.trim().toLowerCase();

const toAttrs = (
  organizationId: string,
  domain: ObservedDomain,
): OrganizationDiscoveryDomainAttributes => ({
  organizationId,
  discoveryDomainId: domain.id,
  domain: domain.domain,
  status: domain.status,
  // Auth0 routes users through a new domain unless told otherwise.
  useForOrganizationDiscovery: domain.use_for_organization_discovery ?? true,
  verificationTxt: domain.verification_txt,
  verificationHost: domain.verification_host,
});

/** The discovery domain with this ID; `undefined` when it or its organization is gone. */
const getById = (organizationId: string, discoveryDomainId: string) =>
  auth0
    .getDiscoveryDomainsByDiscoveryDomainId({
      id: organizationId,
      discovery_domain_id: discoveryDomainId,
    })
    .pipe(
      Effect.map((found) => found as ObservedDomain),
      Effect.catchTag(
        ["OrganizationDiscoveryDomainNotFound", "OrganizationNotFound"],
        () => Effect.undefined,
      ),
    );

/** The organization's discovery domain with this name; `undefined` when there is none. */
const getByName = (organizationId: string, domain: string) =>
  auth0.getNameByDiscoveryDomain({ id: organizationId, discovery_domain: domain }).pipe(
    Effect.map((found) => found as ObservedDomain),
    Effect.catchTag(
      ["OrganizationDiscoveryDomainNotFound", "OrganizationNotFound"],
      () => Effect.undefined,
    ),
  );

/** The organization's discovery domains; `[]` when the organization is gone. */
const listDomains = (organizationId: string) =>
  auth0.getDiscoveryDomains.items({ id: organizationId, take: PAGE_SIZE }).pipe(
    Stream.runCollect,
    Effect.map((domains) => Array.from(domains)),
    Effect.catchTag("OrganizationNotFound", () =>
      Effect.succeed([] as auth0.OrganizationDiscoveryDomain[]),
    ),
  );

/** By the ID in state, else by the domain this resource claims. */
const observe = Effect.fn(function* (
  organizationId: string,
  domain: string,
  output: OrganizationDiscoveryDomainAttributes | undefined,
) {
  if (output !== undefined && output.organizationId === organizationId) {
    const byId = yield* getById(organizationId, output.discoveryDomainId);
    if (byId !== undefined && normalize(byId.domain) === domain) return byId;
  }
  return yield* getByName(organizationId, domain);
});

/** The settings the props manage (props left out are left as they are). */
const desiredSettings = (
  news: OrganizationDiscoveryDomainProps,
  olds: OrganizationDiscoveryDomainProps | undefined,
): DomainSettings => {
  const settings: DomainSettings = {};
  if (news.status !== undefined) settings.status = news.status;
  if (news.useForOrganizationDiscovery !== undefined) {
    settings.use_for_organization_discovery = news.useForOrganizationDiscovery;
  } else if (olds?.useForOrganizationDiscovery !== undefined) {
    // No longer set: back to Auth0's default.
    settings.use_for_organization_discovery = true;
  }
  return settings;
};

export const OrganizationDiscoveryDomainProvider = () =>
  Provider.succeed(OrganizationDiscoveryDomain, {
    stables: [
      "organizationId",
      "discoveryDomainId",
      "domain",
      "verificationTxt",
      "verificationHost",
    ],
    // A discovery domain is removed before its organization.
    nuke: { dependsOn: ["Auth0.Organization"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // An organization keeps its ID across updates: an unresolved ID is a
      // new organization. The domain itself can't be renamed.
      if (
        !isResolved(news.organizationId) ||
        !isResolved(news.domain) ||
        news.organizationId !== olds.organizationId ||
        normalize(news.domain) !== normalize(olds.domain)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const organizationId = output?.organizationId ?? olds?.organizationId;
      const domain = output?.domain ?? olds?.domain;
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: without both there is nothing to find.
      if (typeof organizationId !== "string" || typeof domain !== "string") return undefined;
      const found = yield* observe(organizationId, normalize(domain), output);
      if (found === undefined) return undefined;
      const attrs = toAttrs(organizationId, found);
      if (output !== undefined) return attrs;
      // Found without state: ours only when its organization is.
      return (yield* isOwnedOrganization(organizationId)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const all: OrganizationDiscoveryDomainAttributes[] = [];
      for (const organizationId of yield* ownedOrganizationIds) {
        for (const domain of yield* listDomains(organizationId)) {
          all.push(toAttrs(organizationId, domain));
        }
      }
      return all;
    }),

    reconcile: Effect.fn(function* ({ news, olds, output }) {
      const { organizationId } = news;
      const domain = normalize(news.domain);
      const desired = desiredSettings(news, olds);

      // Observe: by the ID in state, else by the domain.
      let observed = yield* observe(organizationId, domain, output);

      // Ensure: create with every setting at once. A domain the organization
      // already holds answers 409; the list reads are eventually consistent,
      // so the winner may take a moment to show up.
      if (observed === undefined) {
        observed = yield* auth0
          .postDiscoveryDomains({ id: organizationId, domain, ...desired })
          .pipe(
            Effect.map((created) => created as ObservedDomain),
            Effect.catchTag("OrganizationDiscoveryDomainAlreadyExists", (conflict) =>
              getByName(organizationId, domain).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
                Effect.retry({
                  while: (error) => error._tag === "OrganizationDiscoveryDomainAlreadyExists",
                  schedule: Schedule.spaced("1 second"),
                  times: 5,
                }),
              ),
            ),
          );
      }

      // Sync: PATCH only the settings that differ from what Auth0 holds.
      const changed: DomainSettings = {};
      if (desired.status !== undefined && observed.status !== desired.status) {
        changed.status = desired.status;
      }
      if (
        desired.use_for_organization_discovery !== undefined &&
        (observed.use_for_organization_discovery ?? true) !== desired.use_for_organization_discovery
      ) {
        changed.use_for_organization_discovery = desired.use_for_organization_discovery;
      }
      if (Object.keys(changed).length > 0) {
        observed = yield* auth0.patchDiscoveryDomainsByDiscoveryDomainId({
          id: organizationId,
          discovery_domain_id: observed.id,
          ...changed,
        });
      }
      return toAttrs(organizationId, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a domain that is already gone, and 404 when
      // its organization is.
      yield* auth0
        .deleteDiscoveryDomainsByDiscoveryDomainId({
          id: output.organizationId,
          discovery_domain_id: output.discoveryDomainId,
        })
        .pipe(Effect.catchTag("OrganizationNotFound", () => Effect.void));
    }),
  });
