import {
  adapterLayer,
  addressRecords,
  isHostnameTarget,
  type DnsAdapter,
  type DnsConfig,
  type DnsRecord,
} from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import type { Providers } from "../Providers.ts";
import { RecordList } from "./RecordList.ts";

/** The {@link DnsConfig.type} of the bunny.net DNS adapter. */
export const BUNNY_DNS = "Bunny.DNS";

export interface AdapterOptions {
  /**
   * Zone that owns the records: a zone id, the zone's domain, or a
   * `Bunny.DNS.Zone` resource. Found from each hostname when omitted.
   */
  readonly zone?: Input<string> | { readonly zoneId: Input<number> };
}

/**
 * Publish a custom domain's DNS records in a bunny.net DNS zone, from any
 * platform that takes `domain.dns` (an AWS site, a Fly or Railway app, a
 * Cloudflare Worker through Cloudflare for SaaS).
 *
 * Hostnames get a `CNAME`, or `A`/`AAAA` records for an address target.
 * bunny.net flattens a `CNAME` at the zone apex, so an apex hostname works
 * with either. Requires `Bunny.providers()` in the stack. See
 * [DNS Adapters](/infrastructure-as-code/dns-adapters).
 *
 * ### DNS for custom domains
 * **Example:** AWS site on a bunny.net domain
 * ```typescript
 * yield* AWS.Website.StaticSite("Site", {
 *   path: "./dist",
 *   domain: {
 *     name: "www.example.com",
 *     dns: Bunny.DNS.Adapter({ zone: "example.com" }),
 *   },
 * });
 * ```
 *
 * **Example:** A zone from the same stack
 * ```typescript
 * const zone = yield* Bunny.DNS.Zone("Zone", { domain: "example.com" });
 * yield* AWS.Website.StaticSite("Site", {
 *   path: "./dist",
 *   domain: { name: "example.com", dns: Bunny.DNS.Adapter({ zone }) },
 * });
 * ```
 *
 * **Example:** Zone found from the hostname
 * ```typescript
 * // The account's zone for `example.com` is used for `app.example.com`.
 * dns: Bunny.DNS.Adapter()
 * ```
 */
export const Adapter = (options: AdapterOptions = {}): DnsConfig<typeof BUNNY_DNS> => {
  const zone =
    options.zone === undefined || typeof options.zone === "string" || Output.isOutput(options.zone)
      ? (options.zone as Input<string> | undefined)
      : (Output.map(
          (options.zone as { zoneId: Input<number> }).zoneId as Output.Output<number>,
          (id) => String(id),
        ) as unknown as Input<string>);
  return {
    type: BUNNY_DNS,
    ...(zone === undefined ? {} : { zone }),
  };
};

/**
 * The bunny.net DNS adapter, registered by `Bunny.providers()`. Every method
 * declares a `Bunny.DNS.RecordList`: `alias` → `{id}-CNAME` or
 * `{id}-Addresses`, `aliasSet` → `{id}-CNAME`, `records` → `id`.
 */
export const adapter = {
  alias: (id, { zone, name, target }) =>
    isHostnameTarget(target)
      ? RecordList(`${id}-CNAME`, { zone, names: [name], target: target.hostname as string })
      : RecordList(`${id}-Addresses`, {
          zone,
          records: addressRecords(name, target.ipv4, target.ipv6) as DnsRecord[],
        }),
  aliasSet: (id, { zone, names, target }) =>
    RecordList(`${id}-CNAME`, { zone, names, target: target.hostname as string }),
  records: (id, { zone, records, retain }) =>
    RecordList(id, { zone, records: records as DnsRecord[] }).pipe(
      retain === true ? RemovalPolicy.retain() : (effect) => effect,
    ),
} satisfies DnsAdapter<Providers>;

export const AdapterLive = adapterLayer(BUNNY_DNS, adapter);
