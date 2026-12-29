import {
  adapterLayer,
  aliasRecords,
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

/** The {@link DnsConfig.type} of the Cloud DNS adapter. */
export const GCP_DNS = "GCP.DNS";

export interface AdapterOptions {
  /**
   * Managed zone that owns the records: a zone name, a numeric zone id, or
   * a `GCP.DNS.ManagedZone` resource. Inferred from each hostname (the
   * most specific public managed zone in the project) when omitted.
   */
  readonly zone?: Input<string> | { readonly zoneName: Input<string> };
}

/**
 * Publish a custom domain's DNS records in a Google Cloud DNS managed zone,
 * from any platform: an AWS site, a Fly or Railway site, a Lambda Function
 * domain, a Cloudflare Worker through Cloudflare for SaaS.
 *
 * Hostnames get a `CNAME` (or `A`/`AAAA` records for an address target).
 * Cloud DNS cannot put a `CNAME` at a zone apex, so an apex hostname needs
 * an address target. Records are added beside values already published at
 * a name, so other TXT values stay. Requires `GCP.providers()` in the
 * stack. See [DNS Adapters](/infrastructure-as-code/dns-adapters).
 *
 * **Example:** Fly site on a Cloud DNS domain
 * ```typescript
 * yield* Fly.Website.Vite("Web", {
 *   domain: {
 *     name: "app.example.com",
 *     dns: GCP.DNS.Adapter({ zone: "example-com" }),
 *   },
 * });
 * ```
 *
 * **Example:** Zone from a ManagedZone resource
 * ```typescript
 * const zone = yield* GCP.DNS.ManagedZone("Zone", { dnsName: "example.com." });
 *
 * yield* AWS.Website.StaticSite("Site", {
 *   path: "./dist",
 *   domain: { name: "www.example.com", dns: GCP.DNS.Adapter({ zone }) },
 * });
 * ```
 */
export const Adapter = (options: AdapterOptions = {}): DnsConfig<typeof GCP_DNS> => {
  const zone =
    options.zone === undefined || typeof options.zone === "string" || Output.isOutput(options.zone)
      ? (options.zone as Input<string> | undefined)
      : (options.zone as { zoneName: Input<string> }).zoneName;
  return {
    type: GCP_DNS,
    ...(zone === undefined ? {} : { zone }),
  };
};

/**
 * The Cloud DNS adapter, registered by `GCP.providers()`. Every method
 * declares a `GCP.DNS.RecordList`: `alias` → `{id}-CNAME` or
 * `{id}-Addresses`, `aliasSet` → `{id}-CNAME`, `records` → `id`.
 *
 * A zone is pinned by its managed zone name, not its DNS name, so an apex
 * `CNAME` can't be refused while the program is built; the `RecordList`
 * refuses it when it resolves the zone.
 */
export const adapter = {
  alias: (id, { zone, name, target }) =>
    RecordList(`${id}-${isHostnameTarget(target) ? "CNAME" : "Addresses"}`, {
      zone: zone as string | undefined,
      records: aliasRecords(name, target) as DnsRecord[],
    }),
  aliasSet: (id, { zone, names, target }) =>
    RecordList(`${id}-CNAME`, {
      zone: zone as string | undefined,
      names,
      target: target.hostname as string,
    }),
  records: (id, { zone, records, retain }) =>
    RecordList(id, { zone: zone as string | undefined, records: records as DnsRecord[] }).pipe(
      retain === true ? RemovalPolicy.retain() : (effect) => effect,
    ),
} satisfies DnsAdapter<Providers>;

export const AdapterLive = adapterLayer(GCP_DNS, adapter);
