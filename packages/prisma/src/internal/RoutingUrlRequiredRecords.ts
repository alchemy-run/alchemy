import { getService } from "@distilled.cloud/prisma/unstable/management";
import type * as DNS from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { normalizeHostname } from "./Hostname.ts";
import {
  type AppReference,
  notOnABranch,
  resolveServiceId,
  RoutingUrlOperationFailed,
} from "./RoutingUrl.ts";
import { switchboardTarget } from "./Switchboard.ts";

export interface RoutingUrlRequiredRecordsProps {
  /** App ID or Compute output whose service the hostname serves. */
  app: AppReference;
  /** Hostname, normalized. */
  hostname: string;
}

/**
 * The `CNAME` from a RoutingUrl's hostname to the app's regional switchboard,
 * met or not, read from Prisma. A RoutingUrl's `records` lists only what is
 * still to publish, so it cannot drive a DNS host. The `TXT` belongs to
 * `Prisma.DomainOwnership`. It reads the app's
 * switchboard during the deploy, so `app` can be another resource's output.
 * It refuses a service on no Branch before anything is published. It creates
 * nothing in Prisma, so deleting it does nothing.
 */
export interface RoutingUrlRequiredRecords extends Resource<
  "Prisma.RoutingUrlRequiredRecords",
  RoutingUrlRequiredRecordsProps,
  {
    serviceId: string;
    hostname: string;
    records: DNS.DnsRecord[];
  },
  never,
  Providers
> {}

export const RoutingUrlRequiredRecords = Resource<RoutingUrlRequiredRecords>(
  "Prisma.RoutingUrlRequiredRecords",
);

/**
 * The required records for `hostname`, declared under the RoutingUrl `id`.
 * Each hostname gets its own resources, so a hostname change creates new ones
 * and removes the old ones only after the change is saved.
 */
export const requiredRecords = (id: string, app: Input<AppReference>, hostname: string) =>
  RoutingUrlRequiredRecords(`RequiredRecords-${hostname}`, { app, hostname }).pipe(
    Namespace.push(id),
  );

/** The id of the DNS host's record set for `hostname`, under the RoutingUrl `id`. */
export const publishedRecordsId = (hostname: string) => `Records-${hostname}`;

export const RoutingUrlRequiredRecordsProvider = () =>
  Provider.effect(
    RoutingUrlRequiredRecords,
    Effect.gen(function* () {
      return {
        read: Effect.fn(function* ({ output }) {
          return output;
        }),
        reconcile: Effect.fn(function* ({ news }) {
          const serviceId = yield* resolveServiceId(news.app);
          const { data: service } = yield* getService({ serviceId });
          if (service.branchId === null) return yield* notOnABranch(serviceId);
          if (!service.appEndpointDomain) {
            return yield* new RoutingUrlOperationFailed({
              message: `Prisma app '${serviceId}' has no endpoint domain, so '${news.hostname}' has no switchboard to point at; nothing was published.`,
            });
          }
          const hostname = normalizeHostname(news.hostname);
          return {
            serviceId,
            hostname,
            records: [
              {
                name: hostname,
                type: "CNAME" as const,
                value: switchboardTarget(service.appEndpointDomain),
              },
            ],
          };
        }),
        delete: Effect.fn(function* () {}),
      };
    }),
  );
