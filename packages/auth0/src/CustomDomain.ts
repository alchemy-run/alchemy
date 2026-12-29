import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  customDomainMetadataKeys,
  desiredMetadata,
  hasOwnMarkers,
  isAlchemyManaged,
  metadataPatch,
  userMetadata,
} from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * Who manages the domain's TLS certificate: Auth0 (`auth0_managed_certs`,
 * it issues and renews one once the domain is verified) or you
 * (`self_managed_certs`, a reverse proxy in front of Auth0 terminates TLS).
 */
export type CustomDomainType = auth0.CustomDomainProvisioningTypeEnum;

/**
 * The HTTP header Auth0 reads the end user's IP address from, when a proxy
 * sits in front of the domain (self-managed certificates). `""` reads none.
 */
export type CustomDomainClientIpHeader = auth0.CustomDomainCustomClientIpHeaderEnum;

/** Verification status of a custom domain. */
export type CustomDomainStatus = auth0.CustomDomainStatusFilterEnum;

/** A DNS record to create so Auth0 can verify the domain. */
export interface CustomDomainVerificationRecord {
  /** Record type: `CNAME` (Auth0-managed certificates) or `TXT`. */
  type: "CNAME" | "TXT";
  /** Fully qualified name of the record, e.g. `login.example.com`. */
  name: string;
  /** Value of the record: the CNAME target or the TXT value. */
  value: string;
}

export interface CustomDomainProps {
  /**
   * The domain, e.g. `login.example.com`. Changing it replaces the custom
   * domain.
   */
  domain: string;
  /**
   * Who manages the TLS certificate. Changing it replaces the custom domain.
   * @default "auth0_managed_certs"
   */
  type?: CustomDomainType;
  /**
   * How the domain is verified when it has self-managed certificates: `txt`
   * (a TXT record). Changing it replaces the custom domain.
   */
  verificationMethod?: "txt";
  /**
   * TLS version policy for Auth0-managed certificates: `recommended` (TLS
   * 1.2 and later).
   */
  tlsPolicy?: "recommended";
  /**
   * The header Auth0 reads the end user's IP address from, for a domain
   * behind your own proxy (`cf-connecting-ip` behind Cloudflare,
   * `x-forwarded-for`, `true-client-ip`, `x-azure-clientip`). Self-managed
   * certificates only: Auth0 refuses it on `auth0_managed_certs` (400 "The
   * 'custom_client_ip_header' cannot be set on auth0_managed domains").
   */
  customClientIpHeader?: CustomDomainClientIpHeader;
  /**
   * Relying party ID passkeys use on this domain (a registrable suffix of
   * the domain, e.g. `example.com` for `login.example.com`). When it is left
   * out, passkeys use the full domain.
   */
  relyingPartyIdentifier?: string;
  /**
   * Your own metadata, readable in Actions as `event.custom_domain.domain_metadata`.
   * Auth0 allows 10 keys per custom domain and Alchemy uses 3
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`), so 7 are left.
   * Values are at most 255 characters. A key removed here is removed from the
   * domain.
   */
  metadata?: Record<string, string>;
  /**
   * Wait during the deploy until Auth0 has verified the domain (and, with
   * Auth0-managed certificates, issued its certificate): ask Auth0 to verify
   * it and poll its status for at most about 90 seconds. The DNS records in
   * `verificationRecords` must already exist, e.g. created by a DNS resource
   * in an earlier deploy. When verification doesn't finish in time the
   * deploy fails with `CustomDomainNotReady`; deploy again later.
   * @default false
   */
  waitForVerification?: boolean;
}

export interface CustomDomainAttributes {
  /** ID of the custom domain (`cd_…`). */
  customDomainId: string;
  /** The domain. */
  domain: string;
  /** Who manages the TLS certificate. */
  type: string;
  /** Verification status: `pending_verification`, `ready` or `failed`. */
  status: CustomDomainStatus;
  /** Whether this is the tenant's primary custom domain. */
  primary: boolean;
  /** Whether this is the domain Auth0 uses by default in emails and links. */
  isDefault: boolean;
  /**
   * The DNS records to create so Auth0 can verify the domain, e.g. with a
   * Cloudflare `DnsRecord` per entry.
   */
  verificationRecords: CustomDomainVerificationRecord[];
  /**
   * The origin your proxy forwards to, for self-managed certificates
   * (`<tenant>-cd-<id>.edge.tenants.auth0.com`).
   */
  originDomainName: string | undefined;
  /** The TLS version policy. */
  tlsPolicy: string | undefined;
  /** The header Auth0 reads the end user's IP address from. */
  customClientIpHeader: string | undefined;
  /** Relying party ID passkeys use on this domain. */
  relyingPartyIdentifier: string | undefined;
  /** Status of the Auth0-managed certificate (`provisioning`, `provisioned`, …). */
  certificateStatus: string | undefined;
  /** Your own metadata, without Alchemy's markers. */
  metadata: Record<string, string>;
}

/** Props for {@link CustomDomain.lookup}: find a custom domain this stack doesn't manage. */
export type CustomDomainLookup =
  | {
      /** The custom domain's ID (`cd_…`). */
      customDomainId: string;
    }
  | {
      /** The domain name, e.g. `login.example.com`. */
      domain: string;
    };

export type CustomDomain = Resource<
  "Auth0.CustomDomain",
  CustomDomainProps,
  CustomDomainAttributes,
  never,
  Providers,
  CustomDomainLookup
>;

/**
 * A custom domain (`login.example.com`) that serves Universal Login and the
 * Authentication API under your own host name instead of the tenant's
 * `*.auth0.com` domain. Universal Login page templates
 * ({@link UniversalLoginTemplate}), partials ({@link PromptPartial}) and
 * ACUL rendering require at least one.
 *
 * Auth0 verifies the domain through DNS: create the records in
 * `verificationRecords` with your DNS provider. With Auth0-managed
 * certificates that is a CNAME to Auth0's edge, and Auth0 issues the
 * certificate once it resolves. `waitForVerification` makes the deploy wait
 * until the domain is ready. Changing `domain`, `type` or
 * `verificationMethod` replaces the custom domain; every other setting
 * updates in place.
 *
 * Alchemy marks the custom domains it creates with three `domainMetadata`
 * keys, so a domain added in the dashboard is never listed by
 * `alchemy nuke`, and one found at the same name is adopted only with
 * `--adopt`. Custom domains need a verified credit card on the Auth0
 * account (Auth0 answers `VerifiedCreditCardRequired` otherwise).
 *
 * @see https://auth0.com/docs/customize/custom-domains
 *
 * ### Adding a custom domain
 * **Example:** Auth0-managed certificate
 * ```typescript
 * const domain = yield* Auth0.CustomDomain("Login", {
 *   domain: "login.example.com",
 * });
 * // domain.verificationRecords: [{ type: "CNAME", name: "login.example.com", value: "…" }]
 * ```
 *
 * **Example:** Behind Cloudflare with your own certificate
 * ```typescript
 * const domain = yield* Auth0.CustomDomain("Login", {
 *   domain: "login.example.com",
 *   type: "self_managed_certs",
 *   verificationMethod: "txt",
 *   customClientIpHeader: "cf-connecting-ip",
 * });
 * ```
 *
 * ### Verifying through DNS
 * Create the verification records with a DNS resource. Auth0 checks them
 * after the domain exists, so wait for verification on a later deploy.
 *
 * **Example:** CNAME record in a Cloudflare zone
 * ```typescript
 * const domain = yield* Auth0.CustomDomain("Login", {
 *   domain: "login.example.com",
 * });
 * yield* Cloudflare.DNS.Record("LoginCname", {
 *   zoneId: zone.zoneId,
 *   name: "login.example.com",
 *   type: "CNAME",
 *   content: Output.map(
 *     domain.verificationRecords,
 *     (records) => records.find((record) => record.type === "CNAME")!.value,
 *   ),
 *   proxied: false,
 * });
 * ```
 *
 * **Example:** Wait for verification once the record exists
 * ```typescript
 * const domain = yield* Auth0.CustomDomain("Login", {
 *   domain: "login.example.com",
 *   waitForVerification: true,
 * });
 * ```
 *
 * ### Looking up an existing domain
 * **Example:** Reference a custom domain by name
 * ```typescript
 * const domain = Auth0.CustomDomain.lookup({ domain: "login.example.com" });
 * ```
 *
 * @resource
 * @product Universal Login
 */
export const CustomDomain = Resource<CustomDomain>("Auth0.CustomDomain");

/**
 * Auth0 didn't finish verifying a custom domain within the deploy's wait
 * (`waitForVerification`). Check the DNS records in `verificationRecords`
 * and deploy again.
 */
export class CustomDomainNotReady extends Data.TaggedError("CustomDomainNotReady")<{
  readonly message: string;
  readonly domain: string;
  readonly status: string;
}> {}

type ObservedDomain =
  | auth0.CustomDomain
  | auth0.GetCustomDomainResponseContent
  | auth0.CreateCustomDomainResponseContent
  | auth0.UpdateCustomDomainResponseContent;

const DEFAULT_TYPE: CustomDomainType = "auth0_managed_certs";

const verificationRecordsOf = (domain: ObservedDomain): CustomDomainVerificationRecord[] =>
  (domain.verification?.methods ?? []).map((method) =>
    // Auth0's schema says `cname` and `txt`, but it answers `CNAME` and `TXT`.
    method.name.toLowerCase() === "cname"
      ? { type: "CNAME" as const, name: domain.domain, value: method.record }
      : { type: "TXT" as const, name: method.domain ?? domain.domain, value: method.record },
  );

const toAttrs = (domain: ObservedDomain): CustomDomainAttributes => ({
  customDomainId: domain.custom_domain_id,
  domain: domain.domain,
  type: domain.type,
  status: domain.status,
  primary: domain.primary,
  isDefault: domain.is_default ?? false,
  verificationRecords: verificationRecordsOf(domain),
  // Only reads (GET, list) carry the origin.
  originDomainName: (domain as auth0.CustomDomain).origin_domain_name,
  tlsPolicy: domain.tls_policy,
  customClientIpHeader: domain.custom_client_ip_header ?? undefined,
  relyingPartyIdentifier: domain.relying_party_identifier,
  certificateStatus: domain.certificate?.status,
  metadata: userMetadata(domain.domain_metadata, customDomainMetadataKeys),
});

/** The custom domain with this ID; `undefined` when missing. */
const getById = (customDomainId: string) =>
  auth0
    .getCustomDomain({ id: customDomainId })
    .pipe(
      Effect.catchTag("CustomDomainNotFound", () =>
        Effect.succeed(undefined as ObservedDomain | undefined),
      ),
    );

/**
 * Every custom domain of the tenant. `GET /custom-domains` answers a bare
 * array, or `{ custom_domains, next }` pages when `take` is given.
 */
const listDomains = Effect.gen(function* () {
  const all: auth0.CustomDomain[] = [];
  let from: string | undefined;
  // A tenant holds a handful of custom domains; bound the walk anyway.
  for (let page = 0; page < 20; page++) {
    const response = yield* auth0.getCustomDomains({ take: 50, ...(from ? { from } : {}) });
    if (Array.isArray(response)) {
      all.push(...response);
      break;
    }
    all.push(...response.custom_domains);
    if (!response.next || response.custom_domains.length === 0) break;
    from = response.next;
  }
  return all;
});

/** The custom domain with exactly this name (Auth0 stores domains lowercase). */
const findByDomain = Effect.fn(function* (domain: string) {
  const wanted = domain.toLowerCase();
  return (yield* listDomains).find((found) => found.domain.toLowerCase() === wanted) as
    | ObservedDomain
    | undefined;
});

/** By the ID in state, else by the domain name. */
const observe = Effect.fn(function* (customDomainId: string | undefined, domain: string) {
  if (customDomainId !== undefined) {
    const byId = yield* getById(customDomainId);
    if (byId !== undefined) return byId;
  }
  return yield* findByDomain(domain);
});

/** Ask Auth0 to verify the domain until it is ready, at most about 90 seconds. */
const waitUntilReady = Effect.fn(function* (domain: ObservedDomain) {
  const id = domain.custom_domain_id;
  const status = yield* auth0.postVerify({ id }).pipe(
    Effect.map((verified) => verified.status),
    Effect.repeat({
      schedule: Schedule.spaced("6 seconds"),
      until: (status) => status === "ready",
      times: 14,
    }),
  );
  if (status !== "ready") {
    return yield* new CustomDomainNotReady({
      message: `Auth0 has not verified ${domain.domain} yet (status ${status}). Create the DNS records in verificationRecords and deploy again.`,
      domain: domain.domain,
      status,
    });
  }
  return yield* auth0.getCustomDomain({ id });
});

export const CustomDomainProvider = () =>
  Provider.succeed(CustomDomain, {
    stables: ["customDomainId", "domain", "type"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds === undefined) return undefined;
      // The domain, certificate type and verification method are fixed at
      // creation: `PATCH /custom-domains/{id}` doesn't take them.
      const sameDomain = news.domain.toLowerCase() === olds.domain.toLowerCase();
      if (
        !sameDomain ||
        (news.type ?? DEFAULT_TYPE) !== (olds.type ?? DEFAULT_TYPE) ||
        news.verificationMethod !== olds.verificationMethod
      ) {
        // A domain name is unique in the tenant: under the same one the
        // replacement would take the old domain, so delete it first.
        return { action: "replace", deleteFirst: sameDomain } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const found =
        "customDomainId" in props
          ? yield* getById(props.customDomainId)
          : yield* findByDomain(props.domain);
      return found === undefined ? undefined : toAttrs(found);
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const domain = output?.domain ?? olds?.domain;
      if (domain === undefined) return undefined;
      const found = yield* observe(output?.customDomainId, domain);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found);
      return (yield* hasOwnMarkers(id, found.domain_metadata, customDomainMetadataKeys))
        ? attrs
        : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      return (yield* listDomains)
        .filter((domain) => isAlchemyManaged(domain.domain_metadata, customDomainMetadataKeys))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const metadata = yield* desiredMetadata(id, news.metadata, customDomainMetadataKeys);

      // Observe: by the ID in state, else by the domain name.
      let domain = yield* observe(output?.customDomainId, news.domain);

      // Ensure: create with every setting. A domain name is unique in the
      // tenant: a concurrent create answers 409, observe the winner.
      if (domain === undefined) {
        domain = yield* auth0
          .createCustomDomain({
            domain: news.domain,
            type: news.type ?? DEFAULT_TYPE,
            ...(news.verificationMethod !== undefined
              ? { verification_method: news.verificationMethod }
              : {}),
            ...(news.tlsPolicy !== undefined ? { tls_policy: news.tlsPolicy } : {}),
            ...(news.customClientIpHeader !== undefined
              ? { custom_client_ip_header: news.customClientIpHeader }
              : {}),
            ...(news.relyingPartyIdentifier !== undefined
              ? { relying_party_identifier: news.relyingPartyIdentifier }
              : {}),
            domain_metadata: metadata,
          })
          .pipe(
            Effect.map((created) => created as ObservedDomain),
            Effect.catchTag("Conflict", (conflict) =>
              findByDomain(news.domain).pipe(
                Effect.flatMap((found) =>
                  found === undefined ? Effect.fail(conflict) : Effect.succeed(found),
                ),
              ),
            ),
          );
      }

      // Sync: PATCH only the settings that differ from what Auth0 holds.
      const update: Omit<auth0.UpdateCustomDomainRequest, "id"> = {};
      if (news.tlsPolicy !== undefined && domain.tls_policy !== news.tlsPolicy) {
        update.tls_policy = news.tlsPolicy;
      }
      if (
        news.customClientIpHeader !== undefined &&
        (domain.custom_client_ip_header ?? "") !== news.customClientIpHeader
      ) {
        update.custom_client_ip_header = news.customClientIpHeader;
      }
      if (
        news.relyingPartyIdentifier !== undefined &&
        domain.relying_party_identifier !== news.relyingPartyIdentifier
      ) {
        update.relying_party_identifier = news.relyingPartyIdentifier;
      }
      const metadataChange = metadataPatch(domain.domain_metadata, metadata);
      if (metadataChange !== undefined) update.domain_metadata = metadataChange;
      if (Object.keys(update).length > 0) {
        domain = yield* auth0.updateCustomDomain({ id: domain.custom_domain_id, ...update });
      }

      if (news.waitForVerification === true && domain.status !== "ready") {
        domain = yield* waitUntilReady(domain);
      }
      return toAttrs(domain);
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 404 for a custom domain that is already gone.
      yield* auth0
        .deleteCustomDomain({ id: output.customDomainId })
        .pipe(Effect.catchTag("CustomDomainNotFound", () => Effect.void));
    }),
  });
