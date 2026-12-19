import type * as workersVpc from "@distilled.cloud/cloudflare/unstable/workers_vpc";

/**
 * The host of a Workers VPC / Connectivity service as Cloudflare returns it,
 * with its inactive variant's keys removed. Cloudflare returns every host
 * variant's keys and sets the inactive ones to `null` (an IPv4 host carries
 * `hostname: null` and `resolver_network: null`), so without this an `in`
 * check picks the hostname variant for every host.
 */
export const observedServiceHost = (host: workersVpc.ServiceHost): workersVpc.ServiceHost =>
  Object.fromEntries(
    Object.entries(host).filter(([, value]) => value !== null && value !== undefined),
  ) as workersVpc.ServiceHost;
