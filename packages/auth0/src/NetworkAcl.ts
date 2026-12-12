import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/**
 * What a rule does with a matching request. Set exactly one of `block`,
 * `allow`, `log` or `redirect`.
 */
export interface NetworkAclAction {
  /** Reject the request. */
  block?: boolean;
  /** Let the request through, skipping rules of a lower priority. */
  allow?: boolean;
  /** Let the request through and record it in the tenant logs. */
  log?: boolean;
  /** Redirect the request to {@link redirectUri}. */
  redirect?: boolean;
  /** Where a `redirect` rule sends the request. */
  redirectUri?: string;
}

/**
 * Request signals a rule compares. A request matches when it matches any of
 * the values given.
 */
export interface NetworkAclMatch {
  /** Autonomous system numbers of the client's network, e.g. `[64496]`. */
  asns?: number[];
  /** Auth0-managed lists, e.g. known bot or abuse sources. */
  auth0Managed?: string[];
  /** ISO 3166-1 alpha-2 country codes, e.g. `["FR"]`. */
  geoCountryCodes?: string[];
  /** ISO 3166-2 subdivision codes, e.g. `["US-CA"]`. */
  geoSubdivisionCodes?: string[];
  /** IPv4 addresses or CIDR ranges of the client, e.g. `["203.0.113.0/24"]`. */
  ipv4Cidrs?: string[];
  /** IPv6 addresses or CIDR ranges of the client. */
  ipv6Cidrs?: string[];
  /** JA3 TLS fingerprints. */
  ja3Fingerprints?: string[];
  /** JA4 TLS fingerprints. */
  ja4Fingerprints?: string[];
  /** User agents. */
  userAgents?: string[];
  /** Hostnames the request was sent to (the tenant's domain or a custom domain). */
  hostnames?: string[];
  /** IPv4 ranges of the connecting address (the last proxy before Auth0). */
  connectingIpv4Cidrs?: string[];
  /** IPv6 ranges of the connecting address. */
  connectingIpv6Cidrs?: string[];
  /** HTTP Message Signature keys whose signatures satisfy the rule, by key ID. */
  httpMessageSignatureKeyIds?: string[];
}

/** Which requests a rule applies to, by the API they reach. */
export type NetworkAclScope =
  | "management"
  | "authentication"
  | "tenant"
  | "dynamic_client_registration"
  | (string & {});

/** A network ACL rule: which requests it matches and what it does with them. */
export interface NetworkAclRule {
  /** What the rule does with a matching request. */
  action: NetworkAclAction;
  /** Signals a request must match. */
  match?: NetworkAclMatch;
  /** Signals a request must not match. */
  notMatch?: NetworkAclMatch;
  /** Whether the rule matches every request (use with care: it can lock you out). */
  matchAll?: boolean;
  /**
   * The API whose requests the rule sees: `management`, `authentication`,
   * `dynamic_client_registration`, or `tenant` for all of them.
   */
  scope: NetworkAclScope;
}

export interface NetworkAclProps {
  /**
   * Description of the ACL. Auth0 ACLs have no name or metadata, so Alchemy
   * stores the ACL's generated physical name at the start of its
   * description (`<physical name> <description>`) and recognizes its ACLs by
   * it.
   */
  description?: string;
  /**
   * Whether the ACL is enforced.
   * @default true
   */
  active?: boolean;
  /**
   * Order in which the ACL is evaluated relative to the tenant's other
   * ACLs (lower first). Updates in place.
   */
  priority?: number;
  /** The rule: which requests it matches and what it does with them. */
  rule: NetworkAclRule;
}

export interface NetworkAclAttributes {
  /** ID of the ACL (`acl_…`). */
  aclId: string;
  /** The ACL's description as Auth0 stores it: the physical name, then the description prop. */
  description: string;
  /** Whether the ACL is enforced. */
  active: boolean;
  /** Evaluation order of the ACL. */
  priority: number | undefined;
  /** The rule, as Auth0 holds it. */
  rule: NetworkAclRule | undefined;
}

export type NetworkAcl = Resource<
  "Auth0.NetworkAcl",
  NetworkAclProps,
  NetworkAclAttributes,
  never,
  Providers
>;

/**
 * A tenant access control list (Tenant ACL Management): a rule that blocks,
 * allows, logs or redirects requests to the tenant by IP range, ASN,
 * country, TLS fingerprint, user agent or hostname.
 *
 * Every setting updates in place. ACLs have no name or metadata: Alchemy
 * writes the ACL's generated physical name at the start of its description
 * and recognizes its ACLs by it, so `alchemy nuke` never lists an ACL it
 * did not create.
 *
 * A `block` rule can lock you, your deploys and your users out of the
 * tenant: scope it as narrowly as you can, and try it first with the `log`
 * action. Tenant ACL Management is an Enterprise feature (other plans answer
 * 403 `NetworkAclNotEntitled`).
 *
 * @see https://auth0.com/docs/secure/tenant-access-control-list
 *
 * ### Logging requests
 * **Example:** Log sign-ins from a range
 * ```typescript
 * yield* Auth0.NetworkAcl("WatchPartnerRange", {
 *   description: "Partner office",
 *   priority: 10,
 *   rule: {
 *     action: { log: true },
 *     match: { ipv4Cidrs: ["203.0.113.0/24"] },
 *     scope: "authentication",
 *   },
 * });
 * ```
 *
 * ### Blocking requests
 * **Example:** Block countries on the Authentication API
 * ```typescript
 * yield* Auth0.NetworkAcl("BlockCountries", {
 *   priority: 1,
 *   rule: {
 *     action: { block: true },
 *     match: { geoCountryCodes: ["KP"] },
 *     scope: "authentication",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Security
 */
export const NetworkAcl = Resource<NetworkAcl>("Auth0.NetworkAcl");

type ObservedAcl =
  | auth0.GetNetworkAclsResponseContent
  | auth0.NetworkAclsResponseContent
  | auth0.SetNetworkAclsResponseContent
  | auth0.UpdateNetworkAclResponseContent;

const PAGE_SIZE = 50;

/** A network ACL Alchemy just created did not show up in the tenant's list. */
export class NetworkAclNotListed extends Data.TaggedError("Auth0.NetworkAclNotListed")<{
  readonly message: string;
}> {}

const definedEntries = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

const matchToWire = (match: NetworkAclMatch | undefined): auth0.NetworkAclMatch | undefined =>
  match === undefined
    ? undefined
    : (definedEntries({
        asns: match.asns,
        auth0_managed: match.auth0Managed,
        geo_country_codes: match.geoCountryCodes,
        geo_subdivision_codes: match.geoSubdivisionCodes,
        ipv4_cidrs: match.ipv4Cidrs,
        ipv6_cidrs: match.ipv6Cidrs,
        ja3_fingerprints: match.ja3Fingerprints,
        ja4_fingerprints: match.ja4Fingerprints,
        user_agents: match.userAgents,
        hostnames: match.hostnames,
        connecting_ipv4_cidrs: match.connectingIpv4Cidrs,
        connecting_ipv6_cidrs: match.connectingIpv6Cidrs,
        http_message_signature:
          match.httpMessageSignatureKeyIds === undefined
            ? undefined
            : { keys: match.httpMessageSignatureKeyIds.map((id) => ({ id })) },
      }) as auth0.NetworkAclMatch);

const matchFromWire = (match: auth0.NetworkAclMatch | undefined): NetworkAclMatch | undefined =>
  match === undefined || match === null
    ? undefined
    : (definedEntries({
        asns: match.asns,
        auth0Managed: match.auth0_managed,
        geoCountryCodes: match.geo_country_codes,
        geoSubdivisionCodes: match.geo_subdivision_codes,
        ipv4Cidrs: match.ipv4_cidrs,
        ipv6Cidrs: match.ipv6_cidrs,
        ja3Fingerprints: match.ja3_fingerprints,
        ja4Fingerprints: match.ja4_fingerprints,
        userAgents: match.user_agents,
        hostnames: match.hostnames,
        connectingIpv4Cidrs: match.connecting_ipv4_cidrs,
        connectingIpv6Cidrs: match.connecting_ipv6_cidrs,
        httpMessageSignatureKeyIds: match.http_message_signature?.keys.map((key) => key.id),
      }) as NetworkAclMatch);

const ruleToWire = (rule: NetworkAclRule): auth0.NetworkAclRule =>
  definedEntries({
    action: definedEntries({
      block: rule.action.block,
      allow: rule.action.allow,
      log: rule.action.log,
      redirect: rule.action.redirect,
      redirect_uri: rule.action.redirectUri,
    }),
    match: matchToWire(rule.match),
    not_match: matchToWire(rule.notMatch),
    match_all: rule.matchAll,
    scope: rule.scope,
  }) as unknown as auth0.NetworkAclRule;

const ruleFromWire = (rule: auth0.NetworkAclRule | undefined): NetworkAclRule | undefined =>
  rule === undefined || rule === null
    ? undefined
    : (definedEntries({
        action: definedEntries({
          block: rule.action?.block,
          allow: rule.action?.allow,
          log: rule.action?.log,
          redirect: rule.action?.redirect,
          redirectUri: rule.action?.redirect_uri,
        }),
        match: matchFromWire(rule.match),
        notMatch: matchFromWire(rule.not_match),
        matchAll: rule.match_all,
        scope: rule.scope,
      }) as unknown as NetworkAclRule);

/** A rule as a comparable value: no `undefined`, no `false` flags Auth0 may fill in. */
const canonicalRule = (rule: auth0.NetworkAclRule | undefined): unknown => {
  const strip = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(strip)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([, v]) => v !== undefined && v !== null && v !== false)
              .map(([k, v]) => [k, strip(v)]),
          )
        : value;
  return strip(rule ?? {});
};

const toAttrs = (acl: ObservedAcl): NetworkAclAttributes => ({
  aclId: acl.id!,
  description: acl.description ?? "",
  active: acl.active ?? false,
  priority: acl.priority,
  rule: ruleFromWire(acl.rule),
});

/** The description Auth0 stores: the physical name, then the user's description. */
const storedDescription = (physicalName: string, description: string | undefined): string =>
  description === undefined || description === "" ? physicalName : `${physicalName} ${description}`;

/** The physical name at the start of a stored description. */
const ownerOf = (description: string | undefined): string | undefined =>
  description?.split(" ", 1)[0];

const getAcl = (aclId: string) =>
  auth0
    .getNetworkAcl({ id: aclId })
    .pipe(Effect.catchTag("NetworkAclNotFound", () => Effect.undefined));

// Without `include_totals`, every page is a bare array of ACLs.
const listAcls = auth0.getNetworkAcls.items({ per_page: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((acls) => Array.from(acls) as auth0.NetworkAclsResponseContent[]),
);

/** The ACL whose description starts with this physical name. */
const findByOwner = Effect.fn(function* (physicalName: string) {
  const acls = yield* listAcls;
  return acls.find((acl) => acl.id !== undefined && ownerOf(acl.description) === physicalName);
});

/** By the ID in state, else by the physical name at the start of the description. */
const observe = Effect.fn(function* (aclId: string | undefined, physicalName: string) {
  if (aclId !== undefined) {
    const byId = yield* getAcl(aclId);
    if (byId !== undefined) return { acl: byId as ObservedAcl, byId: true };
  }
  const byOwner = yield* findByOwner(physicalName);
  return byOwner === undefined ? undefined : { acl: byOwner as ObservedAcl, byId: false };
});

export const NetworkAclProvider = () =>
  Provider.succeed(NetworkAcl, {
    stables: ["aclId"],
    // A rule can reference an HTTP Message Signature key: delete the ACL first.
    nuke: { dependsOn: ["Auth0.NetworkAclKey"] },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ id, output, previous }) {
      const physicalName = yield* createPhysicalName({ id });
      const found = yield* observe(output?.aclId, physicalName);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.acl);
      const owned =
        found.byId ||
        (previous !== undefined && previous.aclId === found.acl.id) ||
        ownerOf(found.acl.description) === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const acls = yield* listAcls;
      return acls
        .filter((acl) => acl.id !== undefined && hasPhysicalNameShape(ownerOf(acl.description)))
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const physicalName = yield* createPhysicalName({ id });
      const description = storedDescription(physicalName, news.description);
      const active = news.active ?? true;
      const rule = ruleToWire(news.rule);

      // Observe: by the ID in state, else by the description's physical name.
      let acl: ObservedAcl | undefined = (yield* observe(output?.aclId, physicalName))?.acl;

      // Ensure: Auth0's create may answer without the new ACL's ID, so the
      // ACL is read back by its description.
      if (acl === undefined) {
        const created = (yield* auth0.createNetworkAcl({
          description,
          active,
          ...(news.priority !== undefined ? { priority: news.priority } : {}),
          rule,
        })) as Partial<auth0.NetworkAclsResponseContent>;
        acl =
          created.id !== undefined
            ? (created as ObservedAcl)
            : ((yield* findByOwner(physicalName).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(
                        new NetworkAclNotListed({
                          message: `Auth0 network ACL ${physicalName} was created but is not listed`,
                        }),
                      )
                    : Effect.succeed(found),
                ),
                // The tenant's list can lag the create by a moment.
                Effect.retry({
                  while: (error) => error._tag === "Auth0.NetworkAclNotListed",
                  schedule: Schedule.spaced("1 second"),
                  times: 5,
                }),
              )) as ObservedAcl);
      }
      const aclId = acl.id!;

      // Sync: the rule is written whole with PUT; the other fields with PATCH.
      if (!deepEqual(canonicalRule(acl.rule), canonicalRule(rule))) {
        acl = yield* auth0.putNetworkAcl({
          id: aclId,
          description,
          active,
          ...(news.priority !== undefined ? { priority: news.priority } : {}),
          rule,
        });
      } else {
        const changed: { description?: string; active?: boolean; priority?: number } = {};
        if (acl.description !== description) changed.description = description;
        if (acl.active !== active) changed.active = active;
        if (news.priority !== undefined && acl.priority !== news.priority) {
          changed.priority = news.priority;
        }
        if (Object.keys(changed).length > 0) {
          acl = yield* auth0.updateNetworkAcl({ id: aclId, ...changed });
        }
      }
      return toAttrs({ ...acl, id: aclId });
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* auth0
        .deleteNetworkAcl({ id: output.aclId })
        .pipe(Effect.catchTag("NetworkAclNotFound", () => Effect.void));
    }),
  });
