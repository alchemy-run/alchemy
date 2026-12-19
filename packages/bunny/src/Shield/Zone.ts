import * as shield from "@distilled.cloud/bunny/shield";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { subsetDiffers } from "alchemy/Util/equal";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import {
  ACCESS_LIST_ACTIONS,
  type AccessListAction,
  nameOf,
  PLANS,
  type ShieldPlan,
  ShieldUnexpectedResponse,
} from "./internal.ts";

export type { ShieldPlan } from "./internal.ts";

/**
 * bunny.net accepted a Shield zone update but left these settings as they
 * were. It does this, without an error, for settings the zone's Shield plan
 * does not include.
 */
export class ShieldZoneSettingNotApplied extends Data.TaggedError("ShieldZoneSettingNotApplied")<{
  readonly shieldZoneId: number;
  readonly plan: ShieldPlan;
  readonly settings: ReadonlyArray<string>;
}> {
  override get message() {
    return `bunny.net did not apply ${this.settings.join(", ")} to Shield zone ${this.shieldZoneId}: its ${this.plan} plan does not include ${this.settings.length === 1 ? "that setting" : "those settings"} (or that value).`;
  }
}

/** A curated access list, verified bot or API Guardian endpoint the Shield zone does not have. */
export class ShieldZoneUnknownName extends Data.TaggedError("ShieldZoneUnknownName")<{
  readonly shieldZoneId: number;
  readonly kind: "curated access list" | "verified bot" | "API Guardian endpoint";
  readonly requested: string;
  readonly known: ReadonlyArray<string>;
}> {
  override get message() {
    return `Shield zone ${this.shieldZoneId} has no ${this.kind} "${this.requested}". It has: ${this.known.join(", ")}.`;
  }
}

// The index of each name is bunny.net's numeric enum value (GET
// /shield/waf/enums, /shield/ddos/enums, /shield/shield-zone/{id}/api-guardian/enums
// and the SDK's enum docs, 2026-12-19).
const EXECUTION_MODES = ["log", "block"] as const;
const LIMIT_ACTIONS = ["block", "log", "ignore"] as const;
const DDOS_SENSITIVITIES = [
  "off",
  "low",
  "medium",
  "high",
  "challenge",
  "challengeInteractive",
] as const;
const BOT_EXECUTION_MODES = ["log", "challenge"] as const;
const BOT_SENSITIVITIES = ["off", "low", "medium", "high"] as const;
const FINGERPRINT_AGGRESSIONS = ["unknown", "low", "medium", "high", "custom"] as const;
const BOT_CATEGORIES = [
  "none",
  "seo",
  "aiScraper",
  "aiTool",
  "tool",
  "ads",
  "preview",
  "social",
] as const;
const BOT_CATEGORY_ACTIONS = ["none", "block", "allow"] as const;
const BOT_ACTIONS = ["none", "block", "allow", "ignore"] as const;
const SCANNING_MODES = ["disabled", "log", "block"] as const;
// Prop name -> the page type in the path (`PUT .../custom-page/nope` -> 400
// "Must be one of: block, ratelimit, challenge", 2026-12-19).
const PAGE_TYPES = { block: "block", rateLimit: "ratelimit", challenge: "challenge" } as const;
const PAGE_NAMES = ["block", "rateLimit", "challenge"] as const;

const indexOf = <Name extends string>(names: ReadonlyArray<Name>, name: Name | undefined) =>
  name === undefined ? undefined : names.indexOf(name);

/** Whether Shield only records what a protection matches (`log`) or acts on it (`block`). */
export type ShieldExecutionMode = (typeof EXECUTION_MODES)[number];

/** What Shield does with a body over the size it can inspect. */
export type ShieldPayloadLimitAction = (typeof LIMIT_ACTIONS)[number];

/**
 * How aggressively Shield mitigates DDoS attacks. `challenge` and
 * `challengeInteractive` put every visitor through a browser check (the
 * second one a visible one): bunny.net's "under attack" mode.
 */
export type ShieldDdosSensitivity = (typeof DDOS_SENSITIVITIES)[number];

/** How long a visitor who passed a DDoS challenge is not challenged again, in seconds. */
export type ShieldDdosChallengeWindow = 900 | 1800 | 3600 | 21600 | 43200 | 86400;

/** Whether bot detection only records the bots it finds (`log`) or challenges them. */
export type ShieldBotExecutionMode = (typeof BOT_EXECUTION_MODES)[number];

/** How readily one bot detection signal flags a request. */
export type ShieldBotSensitivity = (typeof BOT_SENSITIVITIES)[number];

/** How hard the browser fingerprint check probes a visitor's browser. */
export type ShieldFingerprintAggression = Exclude<
  (typeof FINGERPRINT_AGGRESSIONS)[number],
  "unknown"
>;

/** A category of verified bots: search engines, AI scrapers and tools, monitoring tools, ad, link preview and social network crawlers. */
export type ShieldBotCategory = Exclude<(typeof BOT_CATEGORIES)[number], "none">;

/** What Shield does with a whole category of verified bots; `none` leaves each bot to its own action. */
export type ShieldBotCategoryAction = (typeof BOT_CATEGORY_ACTIONS)[number];

/**
 * What Shield does with one verified bot: `allow` it past Shield, `block`
 * it, `ignore` that it is verified and treat it like any visitor, or `none`
 * to follow its category.
 */
export type ShieldBotAction = (typeof BOT_ACTIONS)[number];

/** What a file scanner does with an upload it flags. */
export type ShieldScanningMode = (typeof SCANNING_MODES)[number];

/** A response Shield serves itself: a blocked request, a rate limited one, or a challenge. */
export type ShieldResponsePage = (typeof PAGE_NAMES)[number];

export interface ZoneResponsePages {
  /** HTML shown to a visitor whose request Shield blocked. */
  block?: string;
  /** HTML shown to a visitor who exceeded a rate limit. */
  rateLimit?: string;
  /** HTML shown around the check a challenged visitor has to pass. */
  challenge?: string;
}

export interface ZoneCuratedAccessList {
  /** What Shield does with a request that matches the list. */
  action: AccessListAction;
  /**
   * Whether the list is applied.
   * @default true
   */
  enabled?: boolean;
}

export interface ZoneWaf {
  /**
   * Whether the web application firewall inspects requests.
   * @default true
   */
  enabled?: boolean;
  /** Whether a matching managed rule only records the request (`log`) or stops it (`block`). */
  executionMode?: ShieldExecutionMode;
  /**
   * Id of the WAF profile: the managed rule preset for a kind of site
   * (2 General, 1 WordPress, 3 Drupal, 4 cPanel, 5 Plesk). Applying a
   * profile resets `disabledRules` and `logOnlyRules` to the profile's own,
   * so it is applied before them. A profile can't be unset.
   */
  profileId?: number;
  /** Ids of the managed rules that are switched off, e.g. `["920100"]`. */
  disabledRules?: string[];
  /** Ids of the managed rules that only record a match, whatever `executionMode` says. */
  logOnlyRules?: string[];
  /** Whether the event log keeps the headers of a request a rule matched. */
  requestHeaderLogging?: boolean;
  /** Whether the event log keeps the body of a request a rule matched. */
  requestBodyLogging?: boolean;
  /** Names of the request headers left out of the event log, e.g. `["Authorization", "Cookie"]`. */
  ignoredRequestHeaders?: string[];
  /** Whether the WAF uses bunny.net's real-time threat intelligence. Needs the Advanced plan or higher. */
  realtimeThreatIntelligence?: boolean;
  /** What the WAF does with a request body over the size it can inspect. */
  requestBodyLimitAction?: ShieldPayloadLimitAction;
  /** What the WAF does with a response body over the size it can inspect. */
  responseBodyLimitAction?: ShieldPayloadLimitAction;
  /**
   * Overrides of the WAF engine's variables, by name, e.g.
   * `{ blocking_paranoia_level: "2", allowed_methods: "GET HEAD POST" }`.
   * A variable removed from here goes back to bunny.net's default.
   */
  engineConfig?: Record<string, string>;
}

export interface ZoneDdos {
  /** How aggressively attacks are mitigated. `challenge` is "under attack" mode. */
  sensitivity?: ShieldDdosSensitivity;
  /** How long a visitor who passed a challenge is not challenged again, in seconds. */
  challengeWindow?: ShieldDdosChallengeWindow;
}

export interface ZoneBotDetection {
  /** Whether detected bots are only recorded (`log`) or challenged. */
  executionMode?: ShieldBotExecutionMode;
  /** Sensitivity of the request integrity check (malformed or inconsistent requests). */
  requestIntegrity?: ShieldBotSensitivity;
  /** Sensitivity of the IP address reputation check. */
  ipAddress?: ShieldBotSensitivity;
  /** The browser fingerprint check. */
  browserFingerprint?: {
    /** Sensitivity of the check. */
    sensitivity?: ShieldBotSensitivity;
    /** How hard the check probes the visitor's browser. */
    aggression?: ShieldFingerprintAggression;
    /** Whether the more expensive fingerprint probes run too. The Advanced plan does not include it. */
    complexEnabled?: boolean;
  };
}

export interface ZoneVerifiedBots {
  /** What Shield does with each category of verified bots. */
  categories?: Partial<Record<ShieldBotCategory, ShieldBotCategoryAction>>;
  /**
   * What Shield does with single verified bots, by the user agent token
   * bunny.net lists them under, e.g. `{ ahrefsbot: "block", bingbot: "allow" }`.
   */
  bots?: Record<string, ShieldBotAction>;
}

export interface ZoneUploadScanning {
  /**
   * Whether uploaded files are scanned.
   * @default true
   */
  enabled?: boolean;
  /**
   * What the CSAM scanner does with a file it flags: `block` or `disabled`.
   * The Basic plan fixes it to `block`, and no plan up to Advanced takes
   * `log`.
   */
  csamMode?: ShieldScanningMode;
  /** What the antivirus scanner does with a file it flags. Needs the Advanced plan or higher. */
  antivirusMode?: ShieldScanningMode;
}

export interface ZoneApiGuardianEndpoint {
  /** HTTP method of the endpoint as the specification declares it, e.g. `POST`. */
  method: string;
  /** Path of the endpoint as the specification declares it, e.g. `/orders/{id}`. */
  path: string;
  /** Whether API Guardian protects the endpoint. */
  enabled?: boolean;
  /** Whether request bodies are checked against the endpoint's schema. */
  validateRequestBody?: boolean;
  /** Whether response bodies are checked against the endpoint's schema. */
  validateResponseBody?: boolean;
  /** Whether requests must carry the credentials the specification declares. */
  validateAuthorization?: boolean;
  /** Whether parameters are checked for cross-site scripting. */
  detectXss?: boolean;
  /** Whether parameters are checked for SQL injection. */
  detectSqli?: boolean;
  /** A rate limit on the endpoint: `requestCount` requests per `timeframe` seconds, for everyone (`global`) or per IP address. */
  rateLimit?: {
    /** Whether requests are counted for everyone together or per IP address. */
    type: "global" | "ip";
    /** Number of requests allowed within `timeframe`. */
    requestCount: number;
    /** Length of the counting window, in seconds. */
    timeframe: 1 | 10 | 60 | 300 | 900 | 3600;
  };
}

export interface ZoneApiGuardian {
  /** Whether API Guardian checks requests against the specification. */
  enabled?: boolean;
  /** Whether a request that breaks the specification is only recorded (`log`) or stopped. */
  executionMode?: ShieldExecutionMode;
  /** What API Guardian does with a body over the size it can inspect. */
  bodyLimitAction?: ShieldPayloadLimitAction;
  /** What API Guardian does with a request to a path the specification does not declare. */
  unmatchedPathAction?: ShieldPayloadLimitAction;
  /**
   * The OpenAPI 3.0 specification of the API behind the pull zone, as text
   * (YAML or JSON). bunny.net does not return it, so it is uploaded again
   * only when it or `enforceAuthorization` changes. An upload keeps the
   * settings of the endpoints the new specification still has. The other
   * settings need a specification: declare one here, or upload one first.
   * bunny.net has no call that removes a specification.
   */
  openApiSpec?: string;
  /**
   * Whether an upload of the specification switches authorization checks
   * on for every endpoint it declares. An endpoint listed in `endpoints`
   * with `validateAuthorization` keeps the value declared there.
   */
  enforceAuthorization?: boolean;
  /** Settings of single endpoints of the specification. */
  endpoints?: ZoneApiGuardianEndpoint[];
}

export interface ZoneProps {
  /**
   * Id of the pull zone the Shield zone protects. A pull zone has at most
   * one Shield zone.
   *
   * Changing it replaces the Shield zone.
   */
  pullZoneId: number;
  /**
   * The zone's Shield plan. Only `basic` is free: declaring another one
   * starts bunny.net's monthly charge for the zone, and destroying the
   * resource puts the zone back on `basic`. Omit to leave the plan as it is
   * (`basic` for a new zone).
   */
  plan?: ShieldPlan;
  /**
   * Whether the zone is in learning mode, in which Shield records what it
   * would do without acting. bunny.net starts a new zone in learning mode
   * for a week.
   */
  learningMode?: boolean;
  /** The web application firewall. */
  waf?: ZoneWaf;
  /** DDoS mitigation. */
  ddos?: ZoneDdos;
  /** Detection of unverified bots. Needs the Advanced plan or higher. */
  botDetection?: ZoneBotDetection;
  /** What Shield does with the crawlers and tools bunny.net verifies. */
  verifiedBots?: ZoneVerifiedBots;
  /** Scanning of uploaded files for malware and CSAM. */
  uploadScanning?: ZoneUploadScanning;
  /** Validation of API requests against an OpenAPI specification. Needs the Advanced plan or higher. */
  apiGuardian?: ZoneApiGuardian;
  /**
   * The threat lists bunny.net curates, by the name the dashboard shows
   * (`VPN Providers`, `Common Datacenters`, `TOR Exit Nodes`,
   * `NETMOUNTAINS`, `FireHOL L1`, `AbuseIPDB`, `iCloud Private Relay`, and
   * on the Business plan `FireHOL L2`, `CINS Army`, `IPSum`,
   * `Blocklist DE`, `Emerging Threats`, `BotScout`, `StopForumSpam`,
   * `SpamHaus DROP`, `ThreatFox`). Every one needs the Advanced plan or
   * higher. A list removed from here is switched off. Custom lists are
   * `Bunny.Shield.AccessList` resources.
   */
  accessLists?: Record<string, ZoneCuratedAccessList>;
  /**
   * Whether Shield's block, challenge and rate limit pages are served
   * without bunny.net branding. Needs the Advanced plan or higher.
   */
  whitelabelResponsePages?: boolean;
  /**
   * Your own HTML for the pages Shield serves, per page. bunny.net wraps it
   * in the page's `<body>` and keeps the status code and the challenge
   * itself. A page removed from here is deleted, and Shield serves its
   * generic one again. Needs the Advanced plan or higher.
   */
  responsePages?: ZoneResponsePages;
}

export interface ZoneAttributes {
  /** Numeric id of the Shield zone. */
  shieldZoneId: number;
  /** Id of the pull zone the Shield zone protects. */
  pullZoneId: number;
  /** The zone's Shield plan. */
  plan: ShieldPlan;
  /** Whether the zone is in learning mode. */
  learningMode: boolean;
  /** Whether the web application firewall inspects requests. */
  wafEnabled: boolean;
  /** Whether a matching managed rule records or stops the request. */
  wafExecutionMode: ShieldExecutionMode;
  /** Id of the WAF profile, if one was ever applied. */
  wafProfileId: number | undefined;
  /** How aggressively DDoS attacks are mitigated. */
  ddosSensitivity: ShieldDdosSensitivity;
  /** Number of rate limits the zone's plan allows. */
  rateLimitRulesLimit: number;
  /** Number of custom WAF rules the zone's plan allows. */
  customWafRulesLimit: number;
  /** Number of conditions the zone's plan allows in one rule. */
  ruleConditionsLimit: number;
  /** SHA-256 of the OpenAPI specification (and `enforceAuthorization`) last uploaded for API Guardian. */
  apiGuardianSpecHash: string | undefined;
  /** The response pages this resource uploaded, which it deletes when they are no longer declared. */
  responsePages: ShieldResponsePage[];
}

/**
 * Props for {@link Zone.lookup}: find the Shield zone of a pull zone this
 * stack doesn't manage.
 */
export interface ZoneLookup {
  /** Id of the pull zone the Shield zone protects. */
  pullZoneId: number;
}

export type Zone = Resource<
  "Bunny.Shield.Zone",
  ZoneProps,
  ZoneAttributes,
  never,
  Providers,
  ZoneLookup
>;

/**
 * A bunny.net Shield zone: the security layer in front of one pull zone,
 * with a web application firewall, DDoS mitigation, bot detection, upload
 * scanning, access lists and API validation.
 *
 * A setting you leave out keeps the value the zone has; Alchemy only writes
 * what you declare (and keeps the WAF switched on unless you say otherwise).
 * The zone is created on the free Basic plan and stays on it unless you
 * declare a `plan`. bunny.net silently ignores settings the plan does not
 * include; the deploy then fails with `ShieldZoneSettingNotApplied`.
 *
 * bunny.net has no call that deletes a Shield zone: it lives as long as its
 * pull zone. Destroying this resource switches off what it manages (the
 * WAF, upload scanning, the curated access lists and its response pages)
 * and puts a paid zone back on the Basic plan; the zone itself goes
 * away when the pull zone is deleted. A pull zone that already has a Shield
 * zone, e.g. one enabled in the dashboard or kept from an earlier deploy,
 * is taken over as it is.
 *
 * :::caution
 * Changing `pullZoneId` replaces the Shield zone: protection is set up on
 * the new pull zone and switched off on the old one, and every access list,
 * rate limit and WAF rule declared on the zone is replaced with it.
 * :::
 * @see https://bunny.net/docs/shield
 *
 * ### Protecting a pull zone
 * **Example:** Shield with bunny.net's defaults
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 * });
 * ```
 *
 * ### Web application firewall
 * **Example:** Block with the WordPress profile, except for two noisy rules
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Blog", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   learningMode: false,
 *   waf: {
 *     executionMode: "block",
 *     profileId: 1,
 *     disabledRules: ["941180"],
 *     logOnlyRules: ["933150"],
 *     ignoredRequestHeaders: ["Authorization", "Cookie"],
 *     engineConfig: { blocking_paranoia_level: "2" },
 *   },
 * });
 * ```
 *
 * ### DDoS mitigation
 * **Example:** Under attack: challenge every visitor
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   ddos: { sensitivity: "challenge", challengeWindow: 1800 },
 * });
 * ```
 *
 * ### Bots
 * **Example:** Allow search engines, block AI scrapers and one SEO crawler
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   verifiedBots: {
 *     categories: { seo: "allow", aiScraper: "block" },
 *     bots: { ahrefsbot: "block" },
 *   },
 * });
 * ```
 *
 * **Example:** Challenge unverified bots (Advanced plan)
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   plan: "advanced",
 *   botDetection: {
 *     executionMode: "challenge",
 *     requestIntegrity: "medium",
 *     ipAddress: "high",
 *     browserFingerprint: { sensitivity: "medium", aggression: "low" },
 *   },
 * });
 * ```
 *
 * ### Upload scanning
 * **Example:** Scan uploaded files
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Uploads", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   uploadScanning: { enabled: true },
 * });
 * ```
 *
 * ### Access lists
 * **Example:** Challenge Tor and block a curated threat list (Advanced plan)
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   plan: "advanced",
 *   accessLists: {
 *     "TOR Exit Nodes": { action: "challenge" },
 *     "FireHOL L1": { action: "block" },
 *   },
 * });
 * ```
 *
 * ### API Guardian
 * **Example:** Enforce an OpenAPI specification (Advanced plan)
 * ```typescript
 * const openApiSpec = `
 * openapi: 3.0.3
 * info: { title: Orders, version: "1.0.0" }
 * paths:
 *   /orders:
 *     post:
 *       requestBody:
 *         required: true
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [sku]
 *               properties: { sku: { type: string } }
 *       responses: { "201": { description: Created } }
 * `;
 * const cdn = yield* Bunny.CDN.PullZone("Api", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   plan: "advanced",
 *   apiGuardian: {
 *     enabled: true,
 *     executionMode: "block",
 *     unmatchedPathAction: "log",
 *     openApiSpec,
 *     endpoints: [
 *       {
 *         method: "POST",
 *         path: "/orders",
 *         validateRequestBody: true,
 *         rateLimit: { type: "ip", requestCount: 20, timeframe: 60 },
 *       },
 *     ],
 *   },
 * });
 * ```
 *
 * ### Response pages
 * **Example:** Your own block and rate limit pages (Advanced plan)
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * const shield = yield* Bunny.Shield.Zone("Shield", {
 *   pullZoneId: cdn.pullZoneId,
 *   plan: "advanced",
 *   whitelabelResponsePages: true,
 *   responsePages: {
 *     block: `<h1>Access restricted</h1><p>Write to support@example.com if this is a mistake.</p>`,
 *     rateLimit: `<h1>Too many requests</h1><p>Wait a minute and try again.</p>`,
 *   },
 * });
 * ```
 *
 * ### Looking up an existing Shield zone
 * `Zone.lookup` references the Shield zone of a pull zone Alchemy doesn't
 * manage. It is read during plan and deploy, never created or changed.
 *
 * **Example:** Add a rate limit to a Shield zone enabled in the dashboard
 * ```typescript
 * const shield = Bunny.Shield.Zone.lookup({ pullZoneId: 123456 });
 * const login = yield* Bunny.Shield.RateLimit("Login", {
 *   shieldZoneId: shield.shieldZoneId,
 *   conditions: [{ variable: "requestUri", operator: "beginsWith", value: "/login" }],
 *   requestCount: 10,
 *   timeframe: 10,
 *   blockTime: 60,
 * });
 * ```
 *
 * @resource
 * @product Shield
 */
export const Zone = Resource<Zone>("Bunny.Shield.Zone");

const sorted = (values: ReadonlyArray<string> | null | undefined) => [...(values ?? [])].sort();

/** The zone settings the props declare, in bunny.net's shape. Undeclared ones are `undefined`. */
const desiredSettings = (news: ZoneProps) => ({
  learningMode: news.learningMode,
  wafEnabled: news.waf?.enabled ?? true,
  wafExecutionMode: indexOf(EXECUTION_MODES, news.waf?.executionMode),
  wafDisabledRules: news.waf?.disabledRules && sorted(news.waf.disabledRules),
  wafLogOnlyRules: news.waf?.logOnlyRules && sorted(news.waf.logOnlyRules),
  wafRequestHeaderLoggingEnabled: news.waf?.requestHeaderLogging,
  requestBodyLoggingEnabled: news.waf?.requestBodyLogging,
  wafRequestIgnoredHeaders:
    news.waf?.ignoredRequestHeaders && sorted(news.waf.ignoredRequestHeaders),
  wafRealtimeThreatIntelligenceEnabled: news.waf?.realtimeThreatIntelligence,
  wafRequestBodyLimitAction: indexOf(LIMIT_ACTIONS, news.waf?.requestBodyLimitAction),
  wafResponseBodyLimitAction: indexOf(LIMIT_ACTIONS, news.waf?.responseBodyLimitAction),
  dDoSShieldSensitivity: indexOf(DDOS_SENSITIVITIES, news.ddos?.sensitivity),
  dDoSChallengeWindow: news.ddos?.challengeWindow,
  whitelabelResponsePages: news.whitelabelResponsePages,
});

/** The zone's settings in the shape `desiredSettings` has, lists in the same order. */
const observedSettings = (zone: shield.ShieldZoneResponse): Record<string, unknown> => ({
  ...zone,
  wafDisabledRules: sorted(zone.wafDisabledRules),
  wafLogOnlyRules: sorted(zone.wafLogOnlyRules),
  wafRequestIgnoredHeaders: sorted(zone.wafRequestIgnoredHeaders),
});

/** Names of the declared settings the zone does not have. */
const settingsThatDiffer = (
  desired: Record<string, unknown>,
  observed: Record<string, unknown>,
): string[] => Object.keys(desired).filter((key) => subsetDiffers(desired[key], observed[key]));

const endpointKey = (method: string | null | undefined, path: string | null | undefined) =>
  `${(method ?? "").toUpperCase()} ${path ?? ""}`;

/** The pages this resource uploaded that `declared` no longer lists: an update deletes them. */
const droppedResponsePages = (
  declared: ZoneResponsePages | undefined,
  uploaded: ReadonlyArray<ShieldResponsePage>,
) => uploaded.filter((page) => declared?.[page] === undefined);

export const ZoneProvider = () =>
  Provider.effect(
    Zone,
    Effect.gen(function* () {
      const create = yield* shield.createShieldZone;
      const get = yield* shield.getShieldZoneConfiguration;
      const getByPullZone = yield* shield.getShieldZoneConfigurationByPullZone;
      const update = yield* shield.updateShieldZone;
      const getEngineDefaults = yield* shield.getWAFEngineConfiguration;
      const getScanning = yield* shield.getUploadScanning;
      const updateScanning = yield* shield.updateUploadScanning;
      const getBotDetection = yield* shield.getCurrentBotDetection;
      const updateBotDetection = yield* shield.updateBotDetection;
      const listBots = yield* shield.listBotCategorizations;
      const setCategoryAction = yield* shield.setBotCategoryAction;
      const setBotAction = yield* shield.setBotCategorizationAction;
      const getAccessLists = yield* shield.getAccessLists;
      const configureAccessList = yield* shield.updateAccessListConfiguration;
      const getGuardian = yield* shield.getAPIGuardian;
      const updateGuardian = yield* shield.updateAPIGuardianConfiguration;
      const updateGuardianEndpoint = yield* shield.updateAPIGuardianEndpoint;
      const updateSpec = yield* shield.updateOpenAPISpecification;
      const getPage = yield* shield.getCustomResponsePage;
      const uploadPage = yield* shield.uploadCustomResponsePage;
      const deletePage = yield* shield.deleteCustomResponsePage;

      // By the id in state, else by the pull zone, which has at most one.
      const observe = Effect.fn(function* (shieldZoneId: number | undefined, pullZoneId: number) {
        if (shieldZoneId !== undefined) {
          const byId = yield* get({ shieldZoneId }).pipe(
            Effect.catchTag("ShieldZoneNotFound", () => Effect.undefined),
          );
          if (byId?.data && byId.data.pullZoneId === pullZoneId) return byId.data;
        }
        const byPullZone = yield* getByPullZone({ pullZoneId }).pipe(
          Effect.catchTag("ShieldZoneNotFound", () => Effect.undefined),
        );
        return byPullZone?.data;
      });

      const toAttrs = Effect.fn(function* (
        zone: shield.ShieldZoneResponse,
        apiGuardianSpecHash: string | undefined,
        responsePages: ReadonlyArray<ShieldResponsePage>,
      ) {
        const plan = nameOf(PLANS, zone.planType);
        if (zone.shieldZoneId === undefined || zone.pullZoneId == null || !plan) {
          return yield* new ShieldUnexpectedResponse({
            message: `bunny.net answered Shield zone ${zone.shieldZoneId} without its id, pull zone or plan`,
          });
        }
        return {
          shieldZoneId: zone.shieldZoneId,
          pullZoneId: zone.pullZoneId,
          plan,
          learningMode: zone.learningMode ?? false,
          wafEnabled: zone.wafEnabled ?? false,
          wafExecutionMode: nameOf(EXECUTION_MODES, zone.wafExecutionMode) ?? "log",
          wafProfileId: zone.wafProfileId ?? undefined,
          ddosSensitivity: nameOf(DDOS_SENSITIVITIES, zone.dDoSShieldSensitivity) ?? "off",
          rateLimitRulesLimit: zone.rateLimitRulesLimit ?? 0,
          customWafRulesLimit: zone.customWafRulesLimit ?? 0,
          ruleConditionsLimit: zone.ruleConditionsLimit ?? 0,
          apiGuardianSpecHash,
          responsePages: [...responsePages],
        } satisfies ZoneAttributes;
      });

      const notApplied = (zone: shield.ShieldZoneResponse, settings: ReadonlyArray<string>) =>
        new ShieldZoneSettingNotApplied({
          shieldZoneId: zone.shieldZoneId ?? 0,
          plan: nameOf(PLANS, zone.planType) ?? "basic",
          settings,
        });

      /** The engine variables to write: declared ones that differ, and dropped ones back at their default. */
      const engineConfigDelta = Effect.fn(function* (
        zone: shield.ShieldZoneResponse,
        declared: Record<string, string> | undefined,
        dropped: ReadonlyArray<string>,
      ) {
        if (declared === undefined && dropped.length === 0) return [];
        const response = yield* getEngineDefaults({});
        const defaults = new Map(
          (response.data ?? []).map((entry) => [entry.name ?? "", entry.valueEncoded ?? ""]),
        );
        const current = new Map(defaults);
        for (const entry of zone.wafEngineConfig ?? []) {
          current.set(entry.name ?? "", entry.valueEncoded ?? "");
        }
        const wanted = new Map(Object.entries(declared ?? {}));
        for (const name of dropped) {
          const fallback = defaults.get(name);
          if (!wanted.has(name) && fallback !== undefined) wanted.set(name, fallback);
        }
        return [...wanted]
          .filter(([name, value]) => current.get(name) !== value)
          .map(([name, valueEncoded]) => ({ name, valueEncoded }));
      });

      const syncSettings = Effect.fn(function* (
        observed: shield.ShieldZoneResponse,
        news: ZoneProps,
        olds: ZoneProps | undefined,
      ) {
        const shieldZoneId = observed.shieldZoneId ?? 0;
        const reread = Effect.gen(function* () {
          const response = yield* get({ shieldZoneId });
          return response.data ?? observed;
        });

        // The plan decides which settings bunny.net accepts, so it goes first.
        let zone = observed;
        const planType = indexOf(PLANS, news.plan);
        if (planType !== undefined && zone.planType !== planType) {
          yield* update({ shieldZoneId, shieldZone: { planType } });
          zone = yield* reread;
          if (zone.planType !== planType) return yield* notApplied(zone, ["planType"]);
        }

        // A profile resets the rule lists, so it goes next, on its own.
        const profileId = news.waf?.profileId;
        if (profileId !== undefined && zone.wafProfileId !== profileId) {
          yield* update({ shieldZoneId, shieldZone: { wafProfileId: profileId } });
          zone = yield* reread;
        }

        const desired = desiredSettings(news);
        const declaredEngine = news.waf?.engineConfig;
        const droppedEngine = Object.keys(olds?.waf?.engineConfig ?? {}).filter(
          (name) => declaredEngine?.[name] === undefined,
        );
        const engine = yield* engineConfigDelta(zone, declaredEngine, droppedEngine);
        if (settingsThatDiffer(desired, observedSettings(zone)).length > 0 || engine.length > 0) {
          yield* update({
            shieldZoneId,
            shieldZone: { ...desired, ...(engine.length > 0 ? { wafEngineConfig: engine } : {}) },
          });
          zone = yield* reread;
          const ignored = settingsThatDiffer(desired, observedSettings(zone));
          const engineLeft = yield* engineConfigDelta(zone, declaredEngine, droppedEngine);
          if (ignored.length > 0 || engineLeft.length > 0) {
            return yield* notApplied(zone, [
              ...ignored,
              ...engineLeft.map((entry) => `wafEngineConfig.${entry.name}`),
            ]);
          }
        }
        return zone;
      });

      const syncUploadScanning = Effect.fn(function* (
        zone: shield.ShieldZoneResponse,
        scanning: ZoneUploadScanning,
      ) {
        const shieldZoneId = zone.shieldZoneId ?? 0;
        const desired = {
          isEnabled: scanning.enabled ?? true,
          csamScanningMode: indexOf(SCANNING_MODES, scanning.csamMode),
          antivirusScanningMode: indexOf(SCANNING_MODES, scanning.antivirusMode),
        };
        const current = yield* getScanning({ shieldZoneId });
        if (!subsetDiffers(desired, current.data)) return;
        const updated = yield* updateScanning({ shieldZoneId, ...desired });
        const ignored = settingsThatDiffer(desired, { ...updated.data });
        if (ignored.length > 0) {
          return yield* notApplied(
            zone,
            ignored.map((key) => `uploadScanning.${key}`),
          );
        }
      });

      const syncBotDetection = Effect.fn(function* (
        zone: shield.ShieldZoneResponse,
        bots: ZoneBotDetection,
      ) {
        const shieldZoneId = zone.shieldZoneId ?? 0;
        const fingerprint = bots.browserFingerprint;
        const desired = {
          executionMode: indexOf(BOT_EXECUTION_MODES, bots.executionMode),
          requestIntegrity:
            bots.requestIntegrity === undefined
              ? undefined
              : { sensitivity: BOT_SENSITIVITIES.indexOf(bots.requestIntegrity) },
          ipAddress:
            bots.ipAddress === undefined
              ? undefined
              : { sensitivity: BOT_SENSITIVITIES.indexOf(bots.ipAddress) },
          browserFingerprint:
            fingerprint === undefined
              ? undefined
              : {
                  sensitivity: indexOf(BOT_SENSITIVITIES, fingerprint.sensitivity),
                  aggression: indexOf(FINGERPRINT_AGGRESSIONS, fingerprint.aggression),
                  complexEnabled: fingerprint.complexEnabled,
                },
        };
        const current = yield* getBotDetection({ shieldZoneId });
        if (!subsetDiffers(desired, current.data)) return;
        // bunny.net answers 200 and keeps what the plan does not include
        // (`complexEnabled: true` on Advanced came back `false`, 2026-12-19).
        const updated = yield* updateBotDetection({ shieldZoneId, ...desired });
        const answered = updated.data;
        const ignored = [
          ...settingsThatDiffer(
            { executionMode: desired.executionMode },
            { executionMode: answered?.executionMode },
          ),
          ...(["requestIntegrity", "ipAddress", "browserFingerprint"] as const).flatMap((group) =>
            settingsThatDiffer({ ...desired[group] }, { ...answered?.[group] }).map(
              (key) => `${group}.${key}`,
            ),
          ),
        ];
        if (ignored.length > 0) {
          return yield* notApplied(
            zone,
            ignored.map((key) => `botDetection.${key}`),
          );
        }
      });

      const syncVerifiedBots = Effect.fn(function* (shieldZoneId: number, bots: ZoneVerifiedBots) {
        const listed = yield* listBots({ shieldZoneId });
        let categoryChanged = false;
        for (const [name, action] of Object.entries(bots.categories ?? {})) {
          if (action === undefined) continue;
          const category = BOT_CATEGORIES.findIndex((known) => known === name);
          const desired = BOT_CATEGORY_ACTIONS.indexOf(action);
          const group = (listed.categories ?? []).find((entry) => entry.category === category);
          if (group?.categoryAction !== desired) {
            yield* setCategoryAction({ shieldZoneId, category, action: desired });
            categoryChanged = true;
          }
        }
        if (bots.bots === undefined) return;
        // A category's action may move its bots, so read them again.
        const fresh = categoryChanged ? yield* listBots({ shieldZoneId }) : listed;
        const known = (fresh.categories ?? []).flatMap((group) => group.bots ?? []);
        for (const [userAgent, action] of Object.entries(bots.bots)) {
          const bot = known.find((entry) => entry.userAgentMatch === userAgent.toLowerCase());
          if (!bot) {
            return yield* new ShieldZoneUnknownName({
              shieldZoneId,
              kind: "verified bot",
              requested: userAgent,
              known: known.map((entry) => entry.userAgentMatch ?? ""),
            });
          }
          const desired = BOT_ACTIONS.indexOf(action);
          if (bot.action !== desired) {
            yield* setBotAction({ shieldZoneId, botId: bot.botId, action: desired });
          }
        }
      });

      const syncAccessLists = Effect.fn(function* (
        shieldZoneId: number,
        declared: Record<string, ZoneCuratedAccessList>,
        dropped: ReadonlyArray<string>,
      ) {
        if (Object.keys(declared).length === 0 && dropped.length === 0) return;
        const lists = yield* getAccessLists({ shieldZoneId });
        const managed = lists.managedLists ?? [];
        const find = (name: string) =>
          managed.find((list) => list.name?.toLowerCase() === name.toLowerCase());
        for (const [name, settings] of Object.entries(declared)) {
          const list = find(name);
          if (!list) {
            return yield* new ShieldZoneUnknownName({
              shieldZoneId,
              kind: "curated access list",
              requested: name,
              known: managed.map((entry) => entry.name ?? ""),
            });
          }
          const isEnabled = settings.enabled ?? true;
          const action = ACCESS_LIST_ACTIONS.indexOf(settings.action);
          if (list.isEnabled !== isEnabled || list.action !== action) {
            yield* configureAccessList({
              shieldZoneId,
              id: list.configurationId,
              isEnabled,
              action,
            });
          }
        }
        for (const name of dropped) {
          const list = find(name);
          if (list?.isEnabled) {
            yield* configureAccessList({
              shieldZoneId,
              id: list.configurationId,
              isEnabled: false,
            });
          }
        }
      });

      /** Returns the hash of the specification the zone now has. */
      const syncApiGuardian = Effect.fn(function* (
        shieldZoneId: number,
        guardian: ZoneApiGuardian,
        uploadedHash: string | undefined,
      ) {
        // The specification first: without one there is nothing to configure.
        let hash = uploadedHash;
        let current = yield* getGuardian({ shieldZoneId }).pipe(
          Effect.catchTag("ApiGuardianNotConfigured", () => Effect.undefined),
        );
        if (guardian.openApiSpec !== undefined) {
          // `enforceAuthorization` only takes effect with an upload.
          const specHash = yield* sha256(
            JSON.stringify([guardian.openApiSpec, guardian.enforceAuthorization ?? null]),
          );
          // The PATCH is an upsert: it also creates the zone's first
          // specification (the POST refuses a zone that has one).
          if (current?.data === undefined || specHash !== uploadedHash) {
            current = yield* updateSpec({
              shieldZoneId,
              content: guardian.openApiSpec,
              enforceAuthorizationValidation: guardian.enforceAuthorization,
            });
          }
          hash = specHash;
        }

        const desired = {
          isEnabled: guardian.enabled,
          executionMode: indexOf(EXECUTION_MODES, guardian.executionMode),
          bodyLimitAction: indexOf(LIMIT_ACTIONS, guardian.bodyLimitAction),
          unmatchedPathAction: indexOf(LIMIT_ACTIONS, guardian.unmatchedPathAction),
        };
        if (subsetDiffers(desired, current?.data?.configuration)) {
          yield* updateGuardian({ shieldZoneId, ...desired });
        }

        const endpoints = current?.data?.endpoints ?? [];
        for (const endpoint of guardian.endpoints ?? []) {
          const key = endpointKey(endpoint.method, endpoint.path);
          const observed = endpoints.find(
            (entry) => endpointKey(entry.requestMethod, entry.requestPath) === key,
          );
          if (observed?.apiGuardianEndpointId === undefined) {
            return yield* new ShieldZoneUnknownName({
              shieldZoneId,
              kind: "API Guardian endpoint",
              requested: key,
              known: endpoints.map((entry) => endpointKey(entry.requestMethod, entry.requestPath)),
            });
          }
          const wanted = {
            isEnabled: endpoint.enabled,
            validateRequestBodySchema: endpoint.validateRequestBody,
            validateResponseBodySchema: endpoint.validateResponseBody,
            validateAuthorization: endpoint.validateAuthorization,
            detectParameterXss: endpoint.detectXss,
            detectParameterSqli: endpoint.detectSqli,
            ...(endpoint.rateLimit === undefined
              ? {}
              : {
                  rateLimitingEnabled: true,
                  rateLimitingType: endpoint.rateLimit.type === "ip" ? "IP" : "Global",
                  rateLimitingRequestCount: endpoint.rateLimit.requestCount,
                  rateLimitingTimeframe: endpoint.rateLimit.timeframe,
                }),
          };
          if (subsetDiffers(wanted, observed)) {
            yield* updateGuardianEndpoint({
              shieldZoneId,
              endpointId: observed.apiGuardianEndpointId,
              ...wanted,
            });
          }
        }
        return hash;
      });

      /** Returns the pages the zone now has from this resource. */
      const syncResponsePages = Effect.fn(function* (
        shieldZoneId: number,
        declared: ZoneResponsePages | undefined,
        uploaded: ReadonlyArray<ShieldResponsePage>,
      ) {
        const kept: ShieldResponsePage[] = [];
        const dropped = droppedResponsePages(declared, uploaded);
        for (const page of PAGE_NAMES) {
          const pageType = PAGE_TYPES[page];
          const html = declared?.[page];
          if (html === undefined) {
            // Deleting a page that is not there is a 200.
            if (dropped.includes(page)) yield* deletePage({ shieldZoneId, pageType });
            continue;
          }
          const current = yield* getPage({ shieldZoneId, pageType }).pipe(
            Effect.catchTag("CustomResponsePageNotFound", () => Effect.undefined),
          );
          if (current !== html) yield* uploadPage({ shieldZoneId, pageType, body: html });
          kept.push(page);
        }
        return kept;
      });

      return {
        stables: ["shieldZoneId", "pullZoneId"],

        // A Shield zone goes away with its pull zone, which `PullZone`'s
        // list already enumerates.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          // Without the pull zone's id an update can't be told from a replacement.
          if (!output || !("pullZoneId" in news) || !isResolved(news.pullZoneId)) return undefined;
          if (news.pullZoneId !== output.pullZoneId) return { action: "replace" } as const;
          // The pages an update deletes follow from `responsePages` alone,
          // so they are named while other props are still unresolved too.
          if (!isResolved(news.responsePages)) return undefined;
          const dropped = droppedResponsePages(news.responsePages, output.responsePages ?? []);
          if (dropped.length === 0) return undefined;
          return {
            action: "update",
            deletes: dropped.map((page) => ({
              name: `response page ${page}`,
              type: "Bunny.Shield.ResponsePage",
            })),
          } as const;
        }),

        // A Shield zone is owned through its pull zone, which has at most one.
        read: Effect.fn(function* ({ olds, output }) {
          const pullZoneId = output?.pullZoneId ?? olds?.pullZoneId;
          if (pullZoneId === undefined) return undefined;
          const zone = yield* observe(output?.shieldZoneId, pullZoneId);
          return zone
            ? yield* toAttrs(zone, output?.apiGuardianSpecHash, output?.responsePages ?? [])
            : undefined;
        }),

        reconcile: Effect.fn(function* ({ news, olds, output }) {
          const pullZoneId = news.pullZoneId;
          const prior = output?.pullZoneId === pullZoneId ? output : undefined;

          // Observe, then ensure. bunny.net can't delete a Shield zone, so
          // the pull zone may still have the one an earlier deploy made:
          // `ShieldZoneAlreadyExists` is that, or a race, and it is read back.
          const existing = yield* observe(prior?.shieldZoneId, pullZoneId);
          if (!existing) {
            yield* create({ pullZoneId, shieldZone: {} }).pipe(
              Effect.catchTag("ShieldZoneAlreadyExists", () => Effect.void),
            );
          }
          const observed = existing ?? (yield* observe(undefined, pullZoneId));
          if (observed?.shieldZoneId === undefined) {
            return yield* new ShieldUnexpectedResponse({
              message: `bunny.net created a Shield zone for pull zone ${pullZoneId} but does not return it`,
            });
          }
          const shieldZoneId = observed.shieldZoneId;

          // Sync each declared aspect against what the zone has now.
          const zone = yield* syncSettings(observed, news, olds);
          if (news.uploadScanning) yield* syncUploadScanning(zone, news.uploadScanning);
          if (news.botDetection) yield* syncBotDetection(zone, news.botDetection);
          if (news.verifiedBots) yield* syncVerifiedBots(shieldZoneId, news.verifiedBots);
          const declaredLists = news.accessLists ?? {};
          const droppedLists = Object.keys(olds?.accessLists ?? {}).filter(
            (name) => declaredLists[name] === undefined,
          );
          yield* syncAccessLists(shieldZoneId, declaredLists, droppedLists);
          const specHash = news.apiGuardian
            ? yield* syncApiGuardian(shieldZoneId, news.apiGuardian, prior?.apiGuardianSpecHash)
            : prior?.apiGuardianSpecHash;

          const pages = yield* syncResponsePages(
            shieldZoneId,
            news.responsePages,
            prior?.responsePages ?? [],
          );

          return yield* toAttrs(zone, specHash, pages);
        }),

        // bunny.net has no call that deletes a Shield zone; it goes away
        // with its pull zone. Switch off what this resource manages.
        delete: Effect.fn(function* ({ output }) {
          const shieldZoneId = output.shieldZoneId;
          yield* Effect.gen(function* () {
            // What the paid plan added goes first: a zone back on Basic
            // refuses those calls.
            for (const page of output.responsePages ?? []) {
              yield* deletePage({ shieldZoneId, pageType: PAGE_TYPES[page] }).pipe(
                Effect.catchTag("CustomResponsePagePlanRequired", () => Effect.void),
              );
            }
            const scanning = yield* getScanning({ shieldZoneId });
            if (scanning.data?.isEnabled) {
              yield* updateScanning({ shieldZoneId, isEnabled: false });
            }
            const lists = yield* getAccessLists({ shieldZoneId });
            for (const list of lists.managedLists ?? []) {
              if (list.isEnabled) {
                yield* configureAccessList({
                  shieldZoneId,
                  id: list.configurationId,
                  isEnabled: false,
                });
              }
            }
            yield* update({
              shieldZoneId,
              shieldZone: {
                wafEnabled: false,
                ...(output.plan === "basic" ? {} : { planType: 0 }),
              },
            });
          }).pipe(Effect.catchTag("ShieldZoneNotFound", () => Effect.void));
        }),

        lookup: Effect.fn(function* ({ pullZoneId }) {
          const zone = yield* observe(undefined, pullZoneId);
          return zone ? yield* toAttrs(zone, undefined, []) : undefined;
        }),
      };
    }),
  );
