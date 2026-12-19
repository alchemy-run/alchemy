import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { diffTags } from "alchemy/Tags";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";
import { withPullZoneLock } from "./internal.ts";

/** bunny.net answered a pull zone without the members every zone has. */
export class PullZoneUnexpectedResponse extends Data.TaggedError("PullZoneUnexpectedResponse")<{
  readonly message: string;
}> {}

/** A pull zone needs exactly one origin: `originUrl` or `storageZoneId`. */
export class PullZoneOriginInvalid extends Data.TaggedError("PullZoneOriginInvalid")<{
  readonly pullZone: string;
}> {
  override get message() {
    return `Pull zone "${this.pullZone}" needs exactly one of \`originUrl\` and \`storageZoneId\`.`;
  }
}

/** Pricing tier: `standard` serves from every region, `volume` from fewer, cheaper ones. */
export type PullZoneTier = "standard" | "volume";

/** A pricing region a pull zone serves from. */
export type PullZoneGeoZone = "us" | "eu" | "asia" | "sa" | "af";

/** Format of the zone's access logs. */
export type PullZoneLogFormat = "plain" | "json";

/** Protocol of a log forwarding destination. */
export type PullZoneLogForwardingProtocol = "udp" | "tcp" | "tcpEncrypted" | "datadog";

export interface PullZoneLogForwarding {
  /** Host of the syslog (or Datadog) endpoint the logs are sent to. */
  hostname: string;
  /** Port of the endpoint. */
  port: number;
  /**
   * Protocol the logs are sent over.
   * @default "udp"
   */
  protocol?: PullZoneLogForwardingProtocol;
  /** Token sent with the logs; the API key for `datadog`. */
  token?: Redacted.Redacted<string>;
}

export interface PullZoneProps {
  /**
   * Name of the pull zone, unique across all of bunny.net. It is also the
   * zone's hostname: `<name>.b-cdn.net`. If omitted, a unique name is
   * generated. Letters, digits and hyphens.
   *
   * Changing it replaces the zone.
   */
  name?: string;
  /**
   * URL of the origin the zone pulls files from, e.g. `https://example.com`.
   * Set this or `storageZoneId`, not both.
   */
  originUrl?: string;
  /**
   * Id of the storage zone the pull zone serves. Set this or `originUrl`,
   * not both.
   */
  storageZoneId?: number;
  /**
   * `Host` header sent to the origin. Empty sends the origin URL's host.
   * @default ""
   */
  originHostHeader?: string;
  /**
   * Id of a middleware `Bunny.Scripting.EdgeScript` that runs on every
   * request through the zone, between the client, the cache and the origin.
   * Leaving it out detaches the zone's middleware script.
   */
  middlewareScriptId?: number;
  /**
   * Forward the requested hostname to the origin as the `Host` header.
   * @default false
   */
  addHostHeader?: boolean;
  /**
   * Verify the origin's TLS certificate.
   * @default false
   */
  verifyOriginSsl?: boolean;
  /**
   * Follow redirects the origin returns and cache the final response.
   * @default false
   */
  followRedirects?: boolean;
  /**
   * Seconds to wait for a connection to the origin.
   * @default 10
   */
  originConnectTimeout?: number;
  /**
   * Seconds to wait for the origin's response.
   * @default 60
   */
  originResponseTimeout?: number;
  /**
   * How many times a failed origin request is retried.
   * @default 0
   */
  originRetries?: number;
  /**
   * Pricing tier: `standard` (every region) or `volume` (fewer regions,
   * cheaper, for large files).
   * @default "standard"
   */
  tier?: PullZoneTier;
  /**
   * Pricing regions the zone serves from. A request from a region left out
   * is routed to the nearest enabled one.
   * @default ["us", "eu", "asia", "sa", "af"]
   */
  geoZones?: PullZoneGeoZone[];
  /**
   * Seconds the edge caches a file, overriding the origin's headers. `-1`
   * respects the origin's `Cache-Control`; `0` disables caching.
   * @default -1
   */
  cacheMaxAge?: number;
  /**
   * Seconds browsers cache a file, overriding the origin's headers. `-1`
   * matches the edge cache time.
   * @default -1
   */
  browserCacheMaxAge?: number;
  /**
   * Serve one cached file whatever the query string. `false` caches each
   * query string separately.
   * @default true
   */
  ignoreQueryStrings?: boolean;
  /**
   * Query parameters that make up the cache key when `ignoreQueryStrings`
   * is `false`. Empty uses every parameter.
   * @default []
   */
  queryStringVaryParameters?: string[];
  /**
   * Sort query parameters before building the cache key.
   * @default true
   */
  queryStringOrdering?: boolean;
  /**
   * Cache error responses from the origin for a few seconds.
   * @default false
   */
  cacheErrorResponses?: boolean;
  /**
   * Serve the stale file while a fresh one is fetched.
   * @default false
   */
  useStaleWhileUpdating?: boolean;
  /**
   * Serve the stale file while the origin is unreachable.
   * @default false
   */
  useStaleWhileOffline?: boolean;
  /**
   * Cache only file types that are safe to cache (Smart Cache), so HTML and
   * API responses pass through.
   * @default false
   */
  smartCache?: boolean;
  /**
   * Cache large files in slices fetched with range requests (Optimize for
   * video).
   * @default false
   */
  cacheSlice?: boolean;
  /**
   * Strip `Set-Cookie` from responses.
   * @default true
   */
  disableCookies?: boolean;
  /**
   * Cache a separate file for clients that accept WebP.
   * @default false
   */
  webpVary?: boolean;
  /**
   * Cache a separate file for clients that accept AVIF.
   * @default false
   */
  avifVary?: boolean;
  /**
   * Cache a separate file for mobile clients.
   * @default false
   */
  mobileVary?: boolean;
  /**
   * Cache a separate file per client country.
   * @default false
   */
  countryCodeVary?: boolean;
  /**
   * Cache a separate file per requested hostname.
   * @default false
   */
  hostnameVary?: boolean;
  /**
   * Hostnames allowed as `Referer`. A request from another referrer is
   * rejected. Empty allows all.
   * @default []
   */
  allowedReferrers?: string[];
  /**
   * Hostnames rejected as `Referer`.
   * @default []
   */
  blockedReferrers?: string[];
  /**
   * Client IPs rejected by the zone.
   * @default []
   */
  blockedIps?: string[];
  /**
   * Two-letter country codes rejected by the zone.
   * @default []
   */
  blockedCountries?: string[];
  /**
   * Require a signed URL token, made with the zone's `securityKey`, on every
   * request.
   * @default false
   */
  tokenAuthentication?: boolean;
  /**
   * Bind signed URL tokens to the client's IP.
   * @default false
   */
  tokenAuthenticationIpValidation?: boolean;
  /**
   * Answer requests for `/` with 403.
   * @default false
   */
  blockRootPathAccess?: boolean;
  /**
   * Reject `POST` requests.
   * @default false
   */
  blockPostRequests?: boolean;
  /**
   * Add CORS headers to the file extensions in `corsExtensions`.
   * @default true
   */
  cors?: boolean;
  /**
   * File extensions that get CORS headers.
   * @default ["eot", "ttf", "woff", "woff2", "css", "js", "jpg", "jpeg", "png", "webp", "gif", "mp3", "mp4", "mpeg", "svg", "webm"]
   */
  corsExtensions?: string[];
  /**
   * Requests per second one IP may make. `0` is unlimited.
   * @default 0
   */
  requestLimit?: number;
  /**
   * Requests an IP may burst above `requestLimit` before it is blocked.
   * @default 0
   */
  burstSize?: number;
  /**
   * Concurrent connections one IP may hold. `0` is unlimited.
   * @default 0
   */
  connectionLimitPerIp?: number;
  /**
   * Download speed limit per connection, in kB/s. `0` is unlimited.
   * @default 0
   */
  limitRatePerSecond?: number;
  /**
   * Megabytes a connection downloads before `limitRatePerSecond` applies.
   * @default 0
   */
  limitRateAfter?: number;
  /**
   * Bytes the zone may serve per month before it is disabled. `0` is
   * unlimited.
   * @default 0
   */
  monthlyBandwidthLimit?: number;
  /**
   * Route origin requests through one shield location, so the origin sees
   * one cache instead of every edge.
   * @default false
   */
  originShield?: boolean;
  /**
   * Code of the origin shield location (`FR`, `IL`).
   * @default "FR"
   */
  originShieldZoneCode?: string;
  /**
   * Enable Bunny Optimizer (image optimization and minification). Billed
   * monthly per zone.
   * @default false
   */
  optimizer?: boolean;
  /**
   * Optimizer: convert images to WebP for clients that accept it.
   * @default true
   */
  optimizerWebp?: boolean;
  /**
   * Optimizer: minify CSS.
   * @default true
   */
  optimizerMinifyCss?: boolean;
  /**
   * Optimizer: minify JavaScript.
   * @default true
   */
  optimizerMinifyJavascript?: boolean;
  /**
   * Optimizer: image quality for desktop clients, 1 to 100.
   * @default 85
   */
  optimizerImageQuality?: number;
  /**
   * Optimizer: image quality for mobile clients, 1 to 100.
   * @default 70
   */
  optimizerMobileImageQuality?: number;
  /**
   * Optimizer: widest image served to desktop clients, in pixels.
   * @default 1600
   */
  optimizerDesktopMaxWidth?: number;
  /**
   * Optimizer: widest image served to mobile clients, in pixels.
   * @default 800
   */
  optimizerMobileMaxWidth?: number;
  /**
   * Keep access logs for the zone.
   * @default true
   */
  logging?: boolean;
  /**
   * Remove the last part of client IPs from the logs.
   * @default true
   */
  logIpAnonymization?: boolean;
  /**
   * Format of the access logs.
   * @default "json"
   */
  logFormat?: PullZoneLogFormat;
  /**
   * Id of a storage zone the access logs are saved to permanently. Omit to
   * keep only bunny.net's short-lived logs.
   */
  logStorageZoneId?: number;
  /** Forward access logs to a syslog or Datadog endpoint. Omit to turn forwarding off. */
  logForwarding?: PullZoneLogForwarding;
  /**
   * Tags on the pull zone, for grouping zones in the dashboard and API.
   * Keys are compared case-insensitively.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface PullZoneAttributes {
  /** Numeric id of the pull zone. */
  pullZoneId: number;
  /** Name of the pull zone. */
  name: string;
  /** The zone's bunny.net hostname, `<name>.b-cdn.net`. Point a custom hostname's CNAME here. */
  hostname: string;
  /** `https://` URL of the zone's bunny.net hostname. */
  url: string;
  /** URL of the origin, when the zone pulls from a URL. */
  originUrl: string | undefined;
  /** Id of the storage zone the pull zone serves, when it serves one. */
  storageZoneId: number | undefined;
  /** Pricing tier. */
  tier: PullZoneTier;
  /** Key that signs URL tokens when `tokenAuthentication` is on. */
  securityKey: Redacted.Redacted<string>;
  /** Tags on the pull zone. */
  tags: Record<string, string>;
}

/**
 * Props for {@link PullZone.lookup}: find a pull zone this stack doesn't
 * manage by its name.
 */
export interface PullZoneLookup {
  /** Name of the pull zone. */
  name: string;
}

export type PullZone = Resource<
  "Bunny.CDN.PullZone",
  PullZoneProps,
  PullZoneAttributes,
  never,
  Providers,
  PullZoneLookup
>;

/**
 * A bunny.net pull zone: a CDN endpoint at `<name>.b-cdn.net` that caches
 * and serves files from an origin URL or a storage zone.
 *
 * Every setting left out is set to bunny.net's default, so removing a prop
 * restores it. Alchemy recognises a zone as its own by the generated name; a
 * zone found under a `name` you chose, with no prior state, is treated as
 * someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Changing `name` replaces the pull zone. The new zone has a new id and a
 * new `<name>.b-cdn.net` hostname and starts with an empty cache, the old
 * hostname stops serving, and every hostname, edge rule and Shield zone
 * declared on the zone is replaced with it.
 * :::
 * @see https://docs.bunny.net/docs/cdn
 *
 * ### Creating a pull zone
 * **Example:** Cache a website
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 * });
 * ```
 *
 * **Example:** Serve a storage zone
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 * const cdn = yield* Bunny.CDN.PullZone("AssetsCdn", {
 *   storageZoneId: assets.storageZoneId,
 * });
 * ```
 *
 * **Example:** Large files on the volume tier, served from Europe and North America
 * ```typescript
 * const downloads = yield* Bunny.CDN.PullZone("Downloads", {
 *   originUrl: "https://downloads.example.com",
 *   tier: "volume",
 *   geoZones: ["eu", "us"],
 * });
 * ```
 *
 * ### Caching
 * **Example:** Cache for a day at the edge and an hour in browsers
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   cacheMaxAge: 86400,
 *   browserCacheMaxAge: 3600,
 *   useStaleWhileOffline: true,
 * });
 * ```
 *
 * **Example:** Cache per `v` query parameter
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   ignoreQueryStrings: false,
 *   queryStringVaryParameters: ["v"],
 * });
 * ```
 *
 * ### Security
 * **Example:** Allow hotlinking only from your own site
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Images", {
 *   originUrl: "https://example.com",
 *   allowedReferrers: ["example.com", "*.example.com"],
 *   blockedIps: ["203.0.113.7"],
 *   blockedCountries: ["KP"],
 * });
 * ```
 *
 * **Example:** Require signed URLs
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Private", {
 *   originUrl: "https://example.com",
 *   tokenAuthentication: true,
 * });
 * // cdn.securityKey signs the URL tokens
 * ```
 *
 * ### Logging
 * **Example:** Forward access logs to a syslog endpoint
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   logFormat: "plain",
 *   logForwarding: { hostname: "logs.example.com", port: 6514, protocol: "tcpEncrypted" },
 * });
 * ```
 *
 * ### Tags
 * **Example:** Tag a pull zone
 * ```typescript
 * const cdn = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   tags: { team: "web", env: "prod" },
 * });
 * ```
 *
 * ### Middleware scripts
 * A middleware Edge Script changes requests and responses on their way
 * through the zone.
 *
 * **Example:** Running a middleware script on a zone
 * ```typescript
 * const headers = yield* Bunny.Scripting.EdgeScript("Headers", {
 *   scriptType: "middleware",
 *   main: "./src/headers.ts",
 * });
 *
 * const zone = yield* Bunny.CDN.PullZone("Site", {
 *   originUrl: "https://example.com",
 *   middlewareScriptId: headers.scriptId,
 * });
 * ```
 *
 * ### Runtime operations
 * A Worker, Function or Edge Script acts on a zone through a binding, with
 * a scoped API key limited to that zone: `PurgeCache`, `PurgeUrl` and the
 * `Get*Statistics` bindings here, `Bunny.Logging.ReadLogs` and
 * `Bunny.Logging.ReadOriginErrors` for its logs.
 *
 * **Example:** Purging a changed page from a Cloudflare Worker
 * ```typescript
 * export const Site = Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
 *
 * export default class Publisher extends Cloudflare.Worker<Publisher>()(
 *   "Publisher",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const site = yield* Site;
 *     const purgeUrl = yield* Bunny.CDN.PurgeUrl(site);
 *     const purgeCache = yield* Bunny.CDN.PurgeCache(site);
 *     const hostname = yield* site.hostname;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const host = yield* hostname;
 *         // one page
 *         yield* purgeUrl({ url: `https://${host}/pricing` });
 *         // or everything the zone has cached
 *         yield* purgeCache();
 *         return HttpServerResponse.text("purged");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(Bunny.CDN.PurgeUrlHttp, Bunny.CDN.PurgeCacheHttp))),
 * ) {}
 * ```
 *
 * ### Looking up an existing pull zone
 * `PullZone.lookup` references a zone Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a zone created in the dashboard
 * ```typescript
 * const cdn = Bunny.CDN.PullZone.lookup({ name: "my-site" });
 * ```
 *
 * @resource
 * @product CDN
 */
export const PullZone = Resource<PullZone>("Bunny.CDN.PullZone");

const ALL_GEO_ZONES: PullZoneGeoZone[] = ["us", "eu", "asia", "sa", "af"];
const DEFAULT_CORS_EXTENSIONS = [
  "eot",
  "ttf",
  "woff",
  "woff2",
  "css",
  "js",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "mp3",
  "mp4",
  "mpeg",
  "svg",
  "webm",
];
// Index is bunny.net's numeric `LogForwardingProtocol`.
const LOG_FORWARDING_PROTOCOLS: PullZoneLogForwardingProtocol[] = [
  "udp",
  "tcp",
  "tcpEncrypted",
  "datadog",
];

const ORIGIN_URL = 0;
const ORIGIN_STORAGE_ZONE = 2;

const pullZoneName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 48, delimiter: "-" });

const sorted = (values: ReadonlyArray<string> | null | undefined) => [...(values ?? [])].sort();

/** The settings an update can change, under their request names. */
type Settings = Omit<core.UpdatePullZoneRequest, "id">;

/** Every managed setting as the props ask for it; a prop left out is bunny.net's default. */
const desiredSettings = (news: PullZoneProps): Settings => {
  const geoZones = news.geoZones ?? ALL_GEO_ZONES;
  const forwarding = news.logForwarding;
  return {
    OriginHostHeader: news.originHostHeader ?? "",
    // bunny.net detaches the script on `0`; `null` leaves it attached.
    MiddlewareScriptId: news.middlewareScriptId ?? 0,
    AddHostHeader: news.addHostHeader ?? false,
    VerifyOriginSSL: news.verifyOriginSsl ?? false,
    FollowRedirects: news.followRedirects ?? false,
    OriginConnectTimeout: news.originConnectTimeout ?? 10,
    OriginResponseTimeout: news.originResponseTimeout ?? 60,
    OriginRetries: news.originRetries ?? 0,
    Type: news.tier === "volume" ? 1 : 0,
    EnableGeoZoneUS: geoZones.includes("us"),
    EnableGeoZoneEU: geoZones.includes("eu"),
    EnableGeoZoneASIA: geoZones.includes("asia"),
    EnableGeoZoneSA: geoZones.includes("sa"),
    EnableGeoZoneAF: geoZones.includes("af"),
    CacheControlMaxAgeOverride: news.cacheMaxAge ?? -1,
    CacheControlPublicMaxAgeOverride: news.browserCacheMaxAge ?? -1,
    IgnoreQueryStrings: news.ignoreQueryStrings ?? true,
    QueryStringVaryParameters: sorted(news.queryStringVaryParameters),
    EnableQueryStringOrdering: news.queryStringOrdering ?? true,
    CacheErrorResponses: news.cacheErrorResponses ?? false,
    UseStaleWhileUpdating: news.useStaleWhileUpdating ?? false,
    UseStaleWhileOffline: news.useStaleWhileOffline ?? false,
    EnableSmartCache: news.smartCache ?? false,
    EnableCacheSlice: news.cacheSlice ?? false,
    DisableCookies: news.disableCookies ?? true,
    EnableWebpVary: news.webpVary ?? false,
    EnableAvifVary: news.avifVary ?? false,
    EnableMobileVary: news.mobileVary ?? false,
    EnableCountryCodeVary: news.countryCodeVary ?? false,
    EnableHostnameVary: news.hostnameVary ?? false,
    AllowedReferrers: sorted(news.allowedReferrers),
    BlockedReferrers: sorted(news.blockedReferrers),
    BlockedIps: sorted(news.blockedIps),
    BlockedCountries: sorted(news.blockedCountries),
    ZoneSecurityEnabled: news.tokenAuthentication ?? false,
    ZoneSecurityIncludeHashRemoteIP: news.tokenAuthenticationIpValidation ?? false,
    BlockRootPathAccess: news.blockRootPathAccess ?? false,
    BlockPostRequests: news.blockPostRequests ?? false,
    EnableAccessControlOriginHeader: news.cors ?? true,
    AccessControlOriginHeaderExtensions: sorted(news.corsExtensions ?? DEFAULT_CORS_EXTENSIONS),
    RequestLimit: news.requestLimit ?? 0,
    BurstSize: news.burstSize ?? 0,
    ConnectionLimitPerIPCount: news.connectionLimitPerIp ?? 0,
    LimitRatePerSecond: news.limitRatePerSecond ?? 0,
    LimitRateAfter: news.limitRateAfter ?? 0,
    MonthlyBandwidthLimit: news.monthlyBandwidthLimit ?? 0,
    EnableOriginShield: news.originShield ?? false,
    OriginShieldZoneCode: news.originShieldZoneCode ?? "FR",
    OptimizerEnabled: news.optimizer ?? false,
    OptimizerEnableWebP: news.optimizerWebp ?? true,
    OptimizerMinifyCSS: news.optimizerMinifyCss ?? true,
    OptimizerMinifyJavaScript: news.optimizerMinifyJavascript ?? true,
    OptimizerImageQuality: news.optimizerImageQuality ?? 85,
    OptimizerMobileImageQuality: news.optimizerMobileImageQuality ?? 70,
    OptimizerDesktopMaxWidth: news.optimizerDesktopMaxWidth ?? 1600,
    OptimizerMobileMaxWidth: news.optimizerMobileMaxWidth ?? 800,
    EnableLogging: news.logging ?? true,
    LoggingIPAnonymizationEnabled: news.logIpAnonymization ?? true,
    LogFormat: news.logFormat === "plain" ? 0 : 1,
    // The destination of a feature that is off is left as it is: only the
    // switch is compared.
    LoggingSaveToStorage: news.logStorageZoneId !== undefined,
    ...(news.logStorageZoneId !== undefined ? { LoggingStorageZoneId: news.logStorageZoneId } : {}),
    LogForwardingEnabled: forwarding !== undefined,
    ...(forwarding
      ? {
          LogForwardingHostname: forwarding.hostname,
          LogForwardingPort: forwarding.port,
          LogForwardingProtocol: LOG_FORWARDING_PROTOCOLS.indexOf(forwarding.protocol ?? "udp"),
        }
      : {}),
  };
};

/** The same settings as the zone has them now. */
const observedSettings = (zone: core.PullZoneModel): Settings => ({
  OriginHostHeader: zone.OriginHostHeader ?? "",
  // Read back as `null` when the zone has no middleware script.
  MiddlewareScriptId: zone.MiddlewareScriptId ?? 0,
  AddHostHeader: zone.AddHostHeader,
  VerifyOriginSSL: zone.VerifyOriginSSL,
  FollowRedirects: zone.FollowRedirects,
  OriginConnectTimeout: zone.OriginConnectTimeout,
  OriginResponseTimeout: zone.OriginResponseTimeout,
  OriginRetries: zone.OriginRetries,
  Type: zone.Type,
  EnableGeoZoneUS: zone.EnableGeoZoneUS,
  EnableGeoZoneEU: zone.EnableGeoZoneEU,
  EnableGeoZoneASIA: zone.EnableGeoZoneASIA,
  EnableGeoZoneSA: zone.EnableGeoZoneSA,
  EnableGeoZoneAF: zone.EnableGeoZoneAF,
  CacheControlMaxAgeOverride: zone.CacheControlMaxAgeOverride,
  CacheControlPublicMaxAgeOverride: zone.CacheControlPublicMaxAgeOverride,
  IgnoreQueryStrings: zone.IgnoreQueryStrings,
  QueryStringVaryParameters: sorted(zone.QueryStringVaryParameters),
  EnableQueryStringOrdering: zone.EnableQueryStringOrdering,
  CacheErrorResponses: zone.CacheErrorResponses,
  UseStaleWhileUpdating: zone.UseStaleWhileUpdating,
  UseStaleWhileOffline: zone.UseStaleWhileOffline,
  EnableSmartCache: zone.EnableSmartCache,
  EnableCacheSlice: zone.EnableCacheSlice,
  DisableCookies: zone.DisableCookies,
  // Read back as `EnableWebPVary`, written as `EnableWebpVary`.
  EnableWebpVary: zone.EnableWebPVary,
  EnableAvifVary: zone.EnableAvifVary,
  EnableMobileVary: zone.EnableMobileVary,
  EnableCountryCodeVary: zone.EnableCountryCodeVary,
  EnableHostnameVary: zone.EnableHostnameVary,
  AllowedReferrers: sorted(zone.AllowedReferrers),
  BlockedReferrers: sorted(zone.BlockedReferrers),
  BlockedIps: sorted(zone.BlockedIps),
  BlockedCountries: sorted(zone.BlockedCountries),
  ZoneSecurityEnabled: zone.ZoneSecurityEnabled,
  ZoneSecurityIncludeHashRemoteIP: zone.ZoneSecurityIncludeHashRemoteIP,
  BlockRootPathAccess: zone.BlockRootPathAccess,
  BlockPostRequests: zone.BlockPostRequests,
  EnableAccessControlOriginHeader: zone.EnableAccessControlOriginHeader,
  AccessControlOriginHeaderExtensions: sorted(zone.AccessControlOriginHeaderExtensions),
  RequestLimit: zone.RequestLimit,
  BurstSize: zone.BurstSize,
  ConnectionLimitPerIPCount: zone.ConnectionLimitPerIPCount,
  LimitRatePerSecond: zone.LimitRatePerSecond,
  LimitRateAfter: zone.LimitRateAfter,
  MonthlyBandwidthLimit: zone.MonthlyBandwidthLimit,
  EnableOriginShield: zone.EnableOriginShield,
  OriginShieldZoneCode: zone.OriginShieldZoneCode,
  OptimizerEnabled: zone.OptimizerEnabled,
  OptimizerEnableWebP: zone.OptimizerEnableWebP,
  OptimizerMinifyCSS: zone.OptimizerMinifyCSS,
  OptimizerMinifyJavaScript: zone.OptimizerMinifyJavaScript,
  OptimizerImageQuality: zone.OptimizerImageQuality,
  OptimizerMobileImageQuality: zone.OptimizerMobileImageQuality,
  OptimizerDesktopMaxWidth: zone.OptimizerDesktopMaxWidth,
  OptimizerMobileMaxWidth: zone.OptimizerMobileMaxWidth,
  EnableLogging: zone.EnableLogging,
  LoggingIPAnonymizationEnabled: zone.LoggingIPAnonymizationEnabled,
  LogFormat: zone.LogFormat,
  LoggingSaveToStorage: zone.LoggingSaveToStorage,
  LoggingStorageZoneId: zone.LoggingStorageZoneId,
  LogForwardingEnabled: zone.LogForwardingEnabled,
  LogForwardingHostname: zone.LogForwardingHostname,
  LogForwardingPort: zone.LogForwardingPort,
  LogForwardingProtocol: zone.LogForwardingProtocol,
});

/** The desired settings that differ from the observed ones. */
const settingsDelta = (desired: Settings, observed: Settings): Settings =>
  Object.fromEntries(
    Object.entries(desired).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(observed[key as keyof Settings]),
    ),
  ) as Settings;

/** The origin members of a create or update body, or `undefined` when the props name none or both. */
const originOf = (news: PullZoneProps) =>
  news.storageZoneId !== undefined && news.originUrl === undefined
    ? { OriginType: ORIGIN_STORAGE_ZONE, StorageZoneId: news.storageZoneId }
    : news.originUrl !== undefined && news.storageZoneId === undefined
      ? { OriginType: ORIGIN_URL, OriginUrl: news.originUrl }
      : undefined;

export const PullZoneProvider = () =>
  Provider.effect(
    PullZone,
    Effect.gen(function* () {
      const add = yield* core.addPullZone;
      const get = yield* core.getPullZone;
      const update = yield* core.updatePullZone;
      const del = yield* core.deletePullZone;
      const list = yield* core.listPullZones;
      const getTags = yield* core.getPullZoneTags;
      const addTags = yield* core.addPullZoneTags;
      const removeTags = yield* core.removePullZoneTags;

      const tagsOf = (tags: ReadonlyArray<core.PullZoneTagModel>) =>
        Object.fromEntries(
          tags.filter((tag) => tag.Key).map((tag) => [tag.Key ?? "", tag.Value ?? ""] as const),
        );

      const toAttrs = Effect.fn(function* (zone: core.PullZoneModel, tags: Record<string, string>) {
        if (zone.Id === undefined || !zone.Name || !zone.ZoneSecurityKey) {
          return yield* new PullZoneUnexpectedResponse({
            message: `bunny.net pull zone "${zone.Name ?? zone.Id}" is missing its id, name or security key`,
          });
        }
        const hostname =
          zone.Hostnames?.find((host) => host.IsSystemHostname)?.Value ??
          `${zone.Name}.${zone.CnameDomain ?? "b-cdn.net"}`;
        return {
          pullZoneId: zone.Id,
          name: zone.Name,
          hostname,
          url: `https://${hostname}`,
          originUrl: zone.OriginType === ORIGIN_URL ? (zone.OriginUrl ?? undefined) : undefined,
          storageZoneId: zone.OriginType === ORIGIN_STORAGE_ZONE ? zone.StorageZoneId : undefined,
          tier: zone.Type === 1 ? "volume" : "standard",
          securityKey: zone.ZoneSecurityKey,
          tags,
        } satisfies PullZoneAttributes;
      });

      /** The zone's attributes, or `undefined` when it was deleted before its tags were read. */
      const readAttrs = (zone: core.PullZoneModel) =>
        zone.Id === undefined
          ? toAttrs(zone, {})
          : getTags({ id: zone.Id }).pipe(
              Effect.flatMap((tags) => toAttrs(zone, tagsOf(tags))),
              Effect.catchTag("PullZoneNotFound", () => Effect.undefined),
            );

      // The list's `search` index lags a create by a second or two (a zone
      // made moments ago is missing from it), so scan the plain list, which
      // doesn't.
      const findByName = (name: string) =>
        list.items({ page: 1, perPage: 1000 }).pipe(
          Stream.filter((zone) => zone.Name === name),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const observe = Effect.fn(function* (zoneId: number | undefined, name: string) {
        if (zoneId !== undefined) {
          const zone = yield* get({ id: zoneId }).pipe(
            Effect.catchTag("PullZoneNotFound", () => Effect.undefined),
          );
          if (zone) return zone;
        }
        return yield* findByName(name);
      });

      return {
        stables: ["pullZoneId", "name", "hostname", "url"],

        // A pull zone goes before the storage zone or middleware script it
        // serves from, so neither is deleted out from under a live zone.
        // (bunny.net also deletes a storage zone's pull zones with it.)
        nuke: { dependsOn: ["Bunny.Storage.StorageZone", "Bunny.Scripting.EdgeScript"] },

        list: () =>
          list.items({ page: 1, perPage: 1000 }).pipe(
            Stream.filter((zone) => looksAlchemyNamed(zone.Name)),
            Stream.mapEffect(readAttrs),
            Stream.filter((attrs) => attrs !== undefined),
            Stream.runCollect,
            Effect.map((zones) => [...zones]),
          ),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || !output) return undefined;
          const name = yield* pullZoneName(id, news.name);
          return name !== output.name ? ({ action: "replace" } as const) : undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* pullZoneName(id, olds?.name));
          const zone = yield* observe(output?.pullZoneId, name);
          if (!zone) return undefined;
          const attrs = yield* readAttrs(zone);
          if (!attrs) return undefined;
          // bunny.net tags are user data, not an ownership mark: a zone found
          // under an explicit, user-chosen name without prior state may
          // belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = output?.name ?? (yield* pullZoneName(id, news.name));
          const origin = originOf(news);
          if (!origin) return yield* new PullZoneOriginInvalid({ pullZone: name });

          // Observe, then ensure. `PullZoneNameTaken` after a miss is a race
          // with a peer reconcile; read it back.
          const observed = yield* observe(output?.pullZoneId, name);
          const zone =
            observed ??
            (yield* add({ Name: name, ...origin }).pipe(
              Effect.catchTag("PullZoneNameTaken", () => observe(undefined, name)),
            ));
          if (zone?.Id === undefined) {
            return yield* new PullZoneUnexpectedResponse({
              message: `bunny.net pull zone "${name}" is taken, but this account can't see it`,
            });
          }

          // Sync the origin and settings against what the zone has now.
          const originInSync =
            zone.OriginType === origin.OriginType &&
            ("StorageZoneId" in origin
              ? zone.StorageZoneId === origin.StorageZoneId
              : zone.OriginUrl === origin.OriginUrl);
          const delta = settingsDelta(desiredSettings(news), observedSettings(zone));
          const token = news.logForwarding?.token;
          const tokenInSync =
            token === undefined ||
            (zone.LogForwardingToken != null && reveal(zone.LogForwardingToken) === reveal(token));
          const synced =
            originInSync && tokenInSync && Object.keys(delta).length === 0
              ? zone
              : yield* update({
                  id: zone.Id,
                  ...delta,
                  ...(originInSync ? {} : origin),
                  ...(tokenInSync ? {} : { LogForwardingToken: token }),
                }).pipe(withPullZoneLock(zone.Id));

          // Sync tags against the zone's own, not the last deploy's.
          const currentTags = yield* getTags({ id: zone.Id });
          const { removed, upsert } = diffTags(tagsOf(currentTags), news.tags ?? {});
          if (removed.length > 0) yield* removeTags({ id: zone.Id, keys: removed });
          if (upsert.length > 0) yield* addTags({ id: zone.Id, Tags: upsert });

          return yield* toAttrs(synced, news.tags ?? {});
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.pullZoneId }).pipe(
            Effect.catchTag("PullZoneNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const zone = yield* findByName(name);
          return zone ? yield* readAttrs(zone) : undefined;
        }),
      };
    }),
  );
