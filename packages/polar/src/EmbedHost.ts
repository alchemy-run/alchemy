import {
  organizationsAddEmbedHosts,
  organizationsListEmbedHosts,
  organizationsRemoveEmbedHost,
} from "@distilled.cloud/polar";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { currentOrganizationId } from "./internal/Organization.ts";
import type { Providers } from "./Providers.ts";

export interface EmbedHostProps {
  /**
   * Host allowed to embed your checkout, without a scheme: `example.com`,
   * `app.example.com:8443`, or `*.example.com` for every subdomain (but not
   * `example.com` itself). HTTPS is always allowed; HTTP only for local
   * hosts (`localhost`, `*.local`, private addresses). Changing it replaces
   * the entry.
   */
  host: string;
}

export type EmbedHost = Resource<
  "Polar.EmbedHost",
  EmbedHostProps,
  {
    /** The allowed host. */
    host: string;
    /** Organization the host is allowed for. */
    organizationId: string;
  },
  never,
  Providers
>;

/**
 * A host allowed to embed your Polar checkout in an iframe with Polar's
 * embedded checkout script. Polar refuses to render an embedded checkout on
 * any other site.
 *
 * Hosts are plain entries on the organization with no metadata, so
 * `alchemy unsafe nuke` leaves them alone; destroying the stack removes the
 * hosts it added.
 *
 * @see https://polar.sh/docs/features/checkout/embed
 *
 * ### Embedding checkout on your site
 * **Example:** Production and preview domains
 * ```typescript
 * yield* Polar.EmbedHost("Site", { host: "example.com" });
 * yield* Polar.EmbedHost("Previews", { host: "*.preview.example.com" });
 * ```
 *
 * @resource
 * @product Checkout
 */
export const EmbedHost = Resource<EmbedHost>("Polar.EmbedHost");

const listHosts = (organizationId: string) =>
  organizationsListEmbedHosts({ id: organizationId }).pipe(Effect.map((list) => [...list.hosts]));

export const EmbedHostProvider = () =>
  Provider.succeed(EmbedHost, {
    stables: ["organizationId"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (news.host !== olds.host) return { action: "replace" } as const;
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const host = output?.host ?? olds?.host;
      if (host === undefined) return undefined;
      const organizationId = yield* currentOrganizationId;
      const hosts = yield* listHosts(organizationId);
      return hosts.includes(host) ? { host, organizationId } : undefined;
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const organizationId = yield* currentOrganizationId;
      const hosts = yield* listHosts(organizationId);
      if (!hosts.includes(news.host)) {
        yield* organizationsAddEmbedHosts({ id: organizationId, hosts: [news.host] });
      }
      return { host: news.host, organizationId };
    }),

    delete: Effect.fn(function* ({ output }) {
      const hosts = yield* listHosts(output.organizationId);
      if (!hosts.includes(output.host)) return;
      yield* organizationsRemoveEmbedHost({ id: output.organizationId, host: output.host }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
