import * as regions from "@distilled.cloud/daytona/v2/regions";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  movesOrganization,
  organizationIdFor,
  withControlPlaneAuth,
  type OrganizationRef,
} from "./internal/Context.ts";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { rejectV0State } from "./internal/V0State.ts";
import type { Providers } from "./Providers.ts";

export interface RegionProps {
  /** Organization the private region belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Display name (1-100 chars). If omitted, generated from stack, stage, and logical ID. Updated in place. */
  name?: string;
  /** Parent region ID (from `regions.listParentRegions`). Changing replaces. */
  parentRegionId: string;
  /** Private IPv4 CIDR for sandbox addresses (prefix 12-20, default `10.213.0.0/16`). Changing replaces. */
  sandboxCidr?: string;
  /** Per-runner subnet prefix length (22-28, default 24). Changing replaces. */
  subnetPrefixLength?: number;
  /** Custom base domain for preview URLs in this region. Updated in place. */
  previewDomain?: string;
  /** Custom HTTPS base URL for this region's toolbox proxy. Updated in place. */
  toolboxProxyUrl?: string;
}

export interface RegionAttributes {
  /** Generated region ID (pass as `regionId` on `Daytona.Sandbox`). */
  regionId: string;
  /** Organization ID. */
  orgId: string;
  /** Display name. */
  name: string;
  /** Parent region ID. */
  parentRegionId: string;
  /** Region status (`active` or `disabled`). */
  status: regions.RegionStatus;
  /** Private IPv4 CIDR allocated for sandboxes. */
  sandboxCidr: string;
  /** Per-runner subnet prefix length. */
  subnetPrefixLength: number;
  /** Custom preview base domain, if set. */
  previewDomain: string | undefined;
  /** Custom toolbox proxy URL, if set. */
  toolboxProxyUrl: string | undefined;
  /** Number of runners enrolled in this region. */
  runnerCount: number;
  /** When the region was created. */
  createdAt: string;
}

export type Region = Resource<
  "Daytona.Region",
  RegionProps,
  RegionAttributes,
  never,
  Providers,
  RegionLookup
>;

/** Props for {@link Region.lookup}: find an organization region by ID. */
export interface RegionLookup {
  /** Region ID. */
  id: string;
  /** Organization ID (defaults to credentials' org). */
  orgId?: string;
}

/**
 * A self-hosted / private Daytona organization region for enrolling your
 * own Kubernetes sandbox runners. Pair with {@link RegionRegistrationToken}
 * and {@link RegionProxyToken} to bootstrap runners and custom proxies.
 *
 * ### Creating a Private Region
 * **Example:** Dedicated private region under `us`
 * ```typescript
 * export const PrivateUs = Daytona.Region("PrivateUs", {
 *   name: "vpc-us-east",
 *   parentRegionId: "us",
 *   sandboxCidr: "10.214.0.0/16",
 *   previewDomain: "preview.internal.acme.dev",
 * });
 * ```
 *
 * @resource
 * @product Region
 */
export const Region = declarable<Region>()(Resource<Region>("Daytona.Region"));

const toAttributes = (orgId: string, r: regions.OrganizationRegion): RegionAttributes => ({
  regionId: r.id,
  orgId,
  name: r.name,
  parentRegionId: r.parent_region_id,
  status: r.status,
  sandboxCidr: r.sandbox_cidr,
  subnetPrefixLength: r.subnet_prefix_length,
  previewDomain: r.preview_domain ?? undefined,
  toolboxProxyUrl: r.toolbox_proxy_url ?? undefined,
  runnerCount: r.runner_count,
  createdAt: r.created_at,
});

const cpAuth = withControlPlaneAuth("Daytona.Region", { allowOrgKey: true });

const getById = (orgId: string, regionId: string) =>
  cpAuth(
    regions
      .getOrganizationRegion({ org_id: orgId, region_id: regionId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined)),
  );

const findByName = (orgId: string, name: string) =>
  cpAuth(
    regions.listOrganizationRegions.items({ org_id: orgId }).pipe(
      Stream.filter((r) => r.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const RegionProvider = () =>
  Provider.effect(
    Region,
    Effect.succeed({
      stables: [
        "regionId",
        "orgId",
        "parentRegionId",
        "sandboxCidr",
        "subnetPrefixLength",
        "createdAt",
      ],
      list: Effect.fn(function* () {
        const orgId = yield* organizationIdFor(undefined);
        const all = yield* cpAuth(
          regions.listOrganizationRegions.items({ org_id: orgId }).pipe(Stream.runCollect),
        );
        return Array.from(all).map((r) => toAttributes(orgId, r));
      }),
      diff: Effect.fn(function* ({ news, output }) {
        yield* rejectV0State("Daytona.Region", output, "orgId");
        if (output === undefined) return undefined;
        // An organization's ID is stable, so a pending one means it is being
        // created or replaced: move with it.
        const props = news as RegionProps;
        if (parentPending(props.organization)) return { action: "replace" } as const;
        if (!isResolved(news)) return undefined;
        if (
          (yield* movesOrganization(news.organization, output)) ||
          news.parentRegionId !== output.parentRegionId ||
          (news.sandboxCidr !== undefined && news.sandboxCidr !== output.sandboxCidr) ||
          (news.subnetPrefixLength !== undefined &&
            news.subnetPrefixLength !== output.subnetPrefixLength)
        ) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id, orgId }) {
        const resolvedOrgId = orgId ?? (yield* organizationIdFor(undefined));
        const found = yield* getById(resolvedOrgId, id);
        return found === undefined ? undefined : toAttributes(resolvedOrgId, found);
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        yield* rejectV0State("Daytona.Region", output, "orgId");
        const orgId = output?.orgId ?? (yield* organizationIdFor(olds?.organization));
        const name = yield* resolveName(id, olds?.name, output?.name, 100);
        const found =
          (output ? yield* getById(orgId, output.regionId) : undefined) ??
          (yield* findByName(orgId, name));
        if (found === undefined) return undefined;
        const attrs = toAttributes(orgId, found);
        const isSameId = output !== undefined && found.id === output.regionId;
        return (yield* isOwnedName(id, found.name, isSameId, 100))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "regionId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        yield* rejectV0State("Daytona.Region", output, "orgId");
        const orgId = yield* organizationIdFor(news.organization);
        const name = yield* resolveName(id, news.name, output?.name, 100);

        const ownedByName = yield* isOwnedName(id, name, false, 100);
        let current =
          (output ? yield* getById(orgId, output.regionId) : undefined) ??
          (ownedByName ? yield* findByName(orgId, name) : undefined);
        if (current === undefined) {
          current = yield* cpAuth(
            regions.createOrganizationRegion({
              org_id: orgId,
              name,
              parent_region_id: news.parentRegionId,
              sandbox_cidr: news.sandboxCidr,
              subnet_prefix_length: news.subnetPrefixLength,
            }),
          );
        }

        const nameChanged = current.name !== name;
        const desiredDomain = news.previewDomain ?? null;
        const desiredProxy = news.toolboxProxyUrl ?? null;
        const domainChanged = desiredDomain !== (current.preview_domain ?? null);
        const proxyChanged = desiredProxy !== (current.toolbox_proxy_url ?? null);
        if (nameChanged || domainChanged || proxyChanged) {
          current = yield* cpAuth(
            regions.updateOrganizationRegion({
              org_id: orgId,
              region_id: current.id,
              name: nameChanged ? name : undefined,
              preview_domain: domainChanged ? desiredDomain : undefined,
              toolbox_proxy_url: proxyChanged ? desiredProxy : undefined,
            }),
          );
        }

        return toAttributes(orgId, current);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* rejectV0State("Daytona.Region", output, "orgId");
        yield* cpAuth(
          regions
            .deleteOrganizationRegion({ org_id: output.orgId, region_id: output.regionId })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
