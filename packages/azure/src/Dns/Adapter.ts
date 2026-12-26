import {
  adapterLayer,
  aliasRecords,
  DnsAdapterError,
  isHostnameTarget,
  normalizeDnsName,
  type DnsAdapter,
  type DnsConfig,
  type DnsRecord,
} from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { RecordList } from "./RecordList.ts";

/** The {@link DnsConfig.type} of the Azure DNS adapter. */
export const AZURE_DNS = "Azure.Dns";

export interface AdapterOptions {
  /**
   * DNS zone that owns the records: a zone name such as `example.com`, or
   * an `Azure.Dns.Zone` resource (which also supplies its resource group).
   * Inferred from each hostname (the most specific zone in the
   * subscription) when omitted.
   */
  readonly zone?:
    | Input<string>
    | { readonly zoneName: Input<string>; readonly resourceGroup: Input<string> };
  /**
   * Resource group of a zone given by name. When omitted, the zone is
   * found by name across the subscription.
   */
  readonly resourceGroup?: Input<string>;
}

/**
 * Publish a custom domain's DNS records in an Azure DNS zone, from any
 * platform: an AWS site, a Fly or Railway site, a Lambda Function domain, a
 * Cloudflare Worker through Cloudflare for SaaS.
 *
 * Hostnames get a `CNAME` (or `A`/`AAAA` records for an address target).
 * Azure DNS cannot put a `CNAME` at a zone apex, so an apex hostname needs
 * an address target. Records are added beside values already published at
 * a name, so other TXT values stay. Requires `Azure.providers()` in the
 * stack. See [DNS Adapters](/infrastructure-as-code/dns-adapters).
 *
 * **Example:** Fly site on an Azure DNS domain
 * ```typescript
 * yield* Fly.Website.Vite("Web", {
 *   domain: {
 *     name: "app.example.com",
 *     dns: Azure.Dns.Adapter({ zone: "example.com" }),
 *   },
 * });
 * ```
 *
 * **Example:** Zone from an Azure.Dns.Zone resource
 * ```typescript
 * const zone = yield* Azure.Dns.Zone("Zone", { name: "example.com" });
 *
 * yield* AWS.Website.StaticSite("Site", {
 *   path: "./dist",
 *   domain: { name: "www.example.com", dns: Azure.Dns.Adapter({ zone }) },
 * });
 * ```
 */
export const Adapter = (options: AdapterOptions = {}): DnsConfig<typeof AZURE_DNS> => {
  const fromResource =
    options.zone !== undefined && typeof options.zone !== "string" && !Output.isOutput(options.zone)
      ? (options.zone as { zoneName: Input<string>; resourceGroup: Input<string> })
      : undefined;
  const zone = fromResource?.zoneName ?? (options.zone as Input<string> | undefined);
  const resourceGroup = fromResource?.resourceGroup ?? options.resourceGroup;
  return {
    type: AZURE_DNS,
    ...(zone === undefined ? {} : { zone }),
    ...(resourceGroup === undefined ? {} : { options: { resourceGroup } }),
  };
};

/**
 * An Azure DNS zone can't hold a CNAME at its apex. A zone's name is its
 * DNS name, so a zone pinned by name is checked here; a zone resource's
 * name is an unresolved Output, and the `RecordList` refuses it on deploy.
 */
const rejectApexCname = (zone: Input<string> | undefined, name: string) =>
  typeof zone === "string" && normalizeDnsName(name) === normalizeDnsName(zone)
    ? Effect.die(
        new DnsAdapterError({
          message:
            `Azure DNS cannot publish a CNAME at the zone apex "${name}". ` +
            "Point the apex at an address target, or use a DNS host that flattens CNAMEs (Cloudflare).",
        }),
      )
    : Effect.void;

const resourceGroupOf = (options: { readonly [key: string]: unknown } | undefined) =>
  options?.resourceGroup as string | undefined;

/**
 * The Azure DNS adapter, registered by `Azure.providers()`. Every method
 * declares an `Azure.Dns.RecordList`: `alias` → `{id}-CNAME` or
 * `{id}-Addresses`, `aliasSet` → `{id}-CNAME`, `records` → `id`.
 */
export const adapter = {
  alias: (id, { zone, options, name, target }) =>
    (isHostnameTarget(target) ? rejectApexCname(zone, name) : Effect.void).pipe(
      Effect.andThen(
        RecordList(`${id}-${isHostnameTarget(target) ? "CNAME" : "Addresses"}`, {
          zone: zone as string | undefined,
          resourceGroup: resourceGroupOf(options),
          records: aliasRecords(name, target) as DnsRecord[],
        }),
      ),
    ),
  aliasSet: (id, { zone, options, names, target }) =>
    Effect.forEach(names ?? [], (name) => rejectApexCname(zone, name)).pipe(
      Effect.andThen(
        RecordList(`${id}-CNAME`, {
          zone: zone as string | undefined,
          resourceGroup: resourceGroupOf(options),
          names,
          target: target.hostname as string,
        }),
      ),
    ),
  records: (id, { zone, options, records, retain }) =>
    RecordList(id, {
      zone: zone as string | undefined,
      resourceGroup: resourceGroupOf(options),
      records: records as DnsRecord[],
    }).pipe(retain === true ? RemovalPolicy.retain() : (effect) => effect),
} satisfies DnsAdapter<Providers>;

export const AdapterLive = adapterLayer(AZURE_DNS, adapter);
