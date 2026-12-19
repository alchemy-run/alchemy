import {
  organizationDomainsCreate,
  organizationDomainsDelete,
  organizationDomainsList,
  organizationDomainsVerify,
  type OrganizationDomain as PolarOrganizationDomain,
} from "@distilled.cloud/polar";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { currentOrganizationId } from "./internal/Organization.ts";
import type { Providers } from "./Providers.ts";

export interface OrganizationDomainProps {
  /** The domain your organization owns, e.g. `example.com`. Changing it replaces the entry. */
  domain: string;
}

export type OrganizationDomain = Resource<
  "Polar.OrganizationDomain",
  OrganizationDomainProps,
  {
    /** Polar organization domain id. */
    id: string;
    /** The domain. */
    domain: string;
    /** Name of the TXT record that proves ownership. */
    verificationRecordName: string;
    /** Value of the TXT record that proves ownership. */
    verificationRecordValue: string | undefined;
    /** ISO timestamp the domain was verified, or `undefined` until then. */
    verifiedAt: string | undefined;
    /** Organization the domain belongs to. */
    organizationId: string;
  },
  never,
  Providers
>;

/**
 * A domain your Polar organization owns. Once verified with a DNS TXT
 * record, team members who sign in with an email on the domain can join the
 * organization, and SSO can be enforced for it.
 *
 * Deploy creates the domain and exposes the TXT record to publish; each
 * deploy then checks the record and records `verifiedAt` once Polar finds
 * it. Changing `domain` replaces the entry.
 *
 * @see https://polar.sh/docs/features/organization/domains
 *
 * ### Verifying with a DNS record
 * **Example:** Publish the TXT record with Cloudflare
 * ```typescript
 * const domain = yield* Polar.OrganizationDomain("Domain", { domain: "example.com" });
 * yield* Cloudflare.DnsRecord("PolarVerification", {
 *   zoneId: zone.zoneId,
 *   type: "TXT",
 *   name: domain.verificationRecordName,
 *   content: domain.verificationRecordValue,
 * });
 * // the next deploy marks the domain verified
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationDomain = Resource<OrganizationDomain>("Polar.OrganizationDomain");

const toAttrs = (organizationId: string, domain: PolarOrganizationDomain) => ({
  id: domain.id,
  domain: domain.domain,
  verificationRecordName: domain.verification_record_name,
  verificationRecordValue: domain.verification_record_value ?? undefined,
  verifiedAt: domain.verified_at ?? undefined,
  organizationId,
});

const findDomain = (organizationId: string, match: (domain: PolarOrganizationDomain) => boolean) =>
  organizationDomainsList.items({ id: organizationId, limit: 100 }).pipe(
    Stream.filter(match),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  );

export const OrganizationDomainProvider = () =>
  Provider.succeed(OrganizationDomain, {
    stables: ["id", "organizationId", "verificationRecordName"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (news.domain !== olds.domain) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const name = output?.domain ?? olds?.domain;
      if (name === undefined) return undefined;
      const organizationId = yield* currentOrganizationId;
      const domain = yield* findDomain(organizationId, (domain) => domain.domain === name);
      return domain === undefined ? undefined : toAttrs(organizationId, domain);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const organizationId = yield* currentOrganizationId;
      let domain = yield* findDomain(organizationId, (domain) => domain.domain === news.domain);
      if (domain === undefined) {
        domain = yield* organizationDomainsCreate({ id: organizationId, domain: news.domain });
      }
      if (domain.verified_at == null) {
        // Polar checks the TXT record now; until it is published, the domain
        // stays unverified and the next deploy checks again.
        const verified = yield* organizationDomainsVerify({
          id: organizationId,
          domain_id: domain.id,
        }).pipe(Effect.catchTag("OrganizationDomainVerificationFailed", () => Effect.undefined));
        if (verified !== undefined) domain = verified;
      }
      return toAttrs(organizationId, domain);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* organizationDomainsDelete({
        id: output.organizationId,
        domain_id: output.id,
      }).pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
  });
