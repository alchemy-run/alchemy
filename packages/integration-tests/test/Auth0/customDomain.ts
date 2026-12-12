/**
 * Shared gates and names for the tests that need an Auth0 custom domain
 * (CustomDomain, DefaultCustomDomain, UniversalLoginTemplate,
 * PromptPartial).
 *
 * Auth0 refuses every custom domain write without a verified credit card on
 * the account (403 "There must be a verified credit card on file to
 * perform this operation"), trial included. Set `AUTH0_TEST_CUSTOM_DOMAIN=1`
 * on a tenant with a card on file to run the lifecycles that create one.
 */
export const cardOnFile = !!process.env.AUTH0_TEST_CUSTOM_DOMAIN;

/**
 * The domain the lifecycles create unverified names under, one you control
 * (`AUTH0_TEST_CUSTOM_DOMAIN_ROOT`, e.g. `auth0.example.org`). Auth0 refuses
 * IANA special-use names such as `example.com` (409
 * `CustomDomainNameProhibited`), and a name you don't own may be someone
 * else's login domain. Nothing is written to DNS: the domains stay pending
 * verification and are deleted on destroy.
 */
export const customDomainRoot = process.env.AUTH0_TEST_CUSTOM_DOMAIN_ROOT;

/** Whether the lifecycles that create a custom domain run. */
export const customDomainsEnabled = cardOnFile && customDomainRoot !== undefined;

/**
 * Verifying a domain needs a DNS zone the test controls: set
 * `AUTH0_TEST_CUSTOM_DOMAIN_ZONE=1` with Cloudflare credentials (the zone is
 * `CLOUDFLARE_TEST_DNS_ZONE_NAME`, default `alchemy-test-2.us`).
 */
export const customDomainZoneEnabled = !!process.env.AUTH0_TEST_CUSTOM_DOMAIN_ZONE;

export const CUSTOM_DOMAIN_ZONE = process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ?? "alchemy-test-2.us";

/** A DNS label unique to the test user and worktree, from the stage. */
export const labelOf = (stage: string) =>
  stage
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/**
 * A domain for one suite under {@link customDomainRoot}, or under
 * `example.com` (RFC 2606) for the probes that must fail before Auth0
 * looks at the name. `prefix` keeps the suites that run at the same time
 * on different names.
 */
export const exampleDomain = (prefix: string, stage: string) =>
  `${prefix}.${labelOf(stage)}.${customDomainRoot ?? "example.com"}`;

/** An IANA special-use name, which Auth0 refuses as a custom domain. */
export const specialUseDomain = (stage: string) => `login.${labelOf(stage)}.example.com`;

/**
 * The label every lifecycle that creates a custom domain holds: a free
 * tenant has one custom domain slot (409 "You have reached your current
 * maximum of 1 custom domains"), so they take turns.
 */
export const customDomainSlot = "auth0:custom-domain";
