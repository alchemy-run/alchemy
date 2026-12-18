import * as regions from "@distilled.cloud/daytona/v2/regions";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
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
import { resolved, type Ref } from "./internal/Ref.ts";
import { toSeconds } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";
import type { RegionTokenTargetRef } from "./RegionRegistrationToken.ts";

export interface RegionProxyTokenProps {
  /** Organization the region belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Private region this proxy token authenticates for. Changing replaces. */
  region: Ref<RegionTokenTargetRef>;
  /** Display name (1-100 chars). If omitted, generated from stack, stage, and logical ID. Changing replaces. */
  name?: string;
  /** ISO 8601 expiry timestamp. Changing replaces. */
  expiresAt?: string;
  /** Whether the token never expires. Changing replaces. */
  noExpiry?: boolean;
  /**
   * Any value; changing it rotates the token in place: Daytona issues a
   * successor (new `tokenId` and `token`) and the old one keeps working for
   * `overlap`. Use it to rotate a token that never expires.
   */
  rotation?: string;
  /**
   * How long the replaced token keeps working after a rotation (0 to 24 hours).
   * @default 0
   */
  overlap?: Duration.Input;
}

export interface RegionProxyTokenAttributes {
  /** Proxy token ID. */
  tokenId: string;
  /** Organization ID. */
  orgId: string;
  /** Region ID. */
  regionId: string;
  /** Display name. */
  name: string | undefined;
  /** Expiry timestamp, or `undefined` when non-expiring. */
  expiresAt: string | undefined;
  /** When the token was created. */
  createdAt: string;
  /** Secret proxy token returned once on creation (or rotation). */
  token: Redacted.Redacted<string>;
  /** The `rotation` value the current token was issued for. */
  rotation: string | undefined;
}

export type RegionProxyToken = Resource<
  "Daytona.Regions.RegionProxyToken",
  RegionProxyTokenProps,
  RegionProxyTokenAttributes,
  never,
  Providers
>;

/**
 * A proxy authentication token bound to a private Daytona {@link Region}.
 *
 * ### Creating a Region Proxy Token
 * **Example:** Issue a proxy credential for a private region
 * ```typescript
 * import { PrivateUs } from "./project.ts";
 *
 * export const ProxyToken = Daytona.RegionProxyToken("ProxyToken", {
 *   region: PrivateUs,
 *   noExpiry: true,
 * });
 * ```
 *
 * @resource
 * @product Region
 */
export const RegionProxyToken = declarable<RegionProxyToken>()(
  Resource<RegionProxyToken>("Daytona.Regions.RegionProxyToken"),
);

const resolveRegionId = (ref: Ref<RegionTokenTargetRef>): string => {
  const val = resolved(ref);
  return typeof val === "string" ? val : val.regionId;
};

const cpAuth = withControlPlaneAuth("Daytona.Regions.RegionProxyToken", { allowOrgKey: true });

const findProxyToken = (orgId: string, regionId: string, tokenId: string) =>
  cpAuth(
    regions.listRegionProxyTokens.items({ org_id: orgId, region_id: regionId }).pipe(
      Stream.filter((t) => t.id === tokenId),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

const findProxyTokenByName = (orgId: string, regionId: string, name: string) =>
  cpAuth(
    regions.listRegionProxyTokens.items({ org_id: orgId, region_id: regionId }).pipe(
      Stream.filter((t) => t.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const RegionProxyTokenProvider = () =>
  Provider.effect(
    RegionProxyToken,
    Effect.succeed({
      stables: ["orgId", "regionId"],
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (output === undefined) return undefined;
        // Organization and region IDs are stable, so a pending one means it is
        // being created or replaced: mint the token again there.
        const props = news as RegionProxyTokenProps;
        if (parentPending(props.organization) || parentPending(props.region)) {
          return { action: "replace" } as const;
        }
        if (!isResolved(news)) return undefined;
        const name = yield* resolveName(
          id,
          news.name,
          olds?.name === news.name ? output.name : undefined,
          100,
        );
        const regionId = resolveRegionId(news.region);
        if (
          (yield* movesOrganization(news.organization, output)) ||
          regionId !== output.regionId ||
          name !== output.name ||
          (news.expiresAt ?? undefined) !== (olds?.expiresAt ?? undefined) ||
          (news.noExpiry ?? false) !== (olds?.noExpiry ?? false)
        ) {
          return { action: "replace" } as const;
        }
        if ((news.rotation ?? undefined) !== output.rotation) {
          return { action: "update" } as const;
        }
      }),
      read: Effect.fn(function* ({ output }) {
        if (output === undefined) return undefined;
        const found = yield* findProxyToken(output.orgId, output.regionId, output.tokenId);
        if (found === undefined) return undefined;
        return {
          ...output,
          expiresAt: found.expires_at ?? undefined,
        };
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const regionId = resolveRegionId(news.region);
        const name = yield* resolveName(id, news.name, output?.name, 100);

        const byId =
          output !== undefined ? yield* findProxyToken(orgId, regionId, output.tokenId) : undefined;
        if (byId !== undefined && output !== undefined && Redacted.value(output.token) !== "") {
          if ((news.rotation ?? undefined) === output.rotation) {
            return {
              ...output,
              expiresAt: byId.expires_at ?? undefined,
            };
          }
          const rotated = yield* cpAuth(
            regions.rotateRegionProxyToken({
              org_id: orgId,
              region_id: regionId,
              proxy_token_id: byId.id,
              name,
              expires_at: news.expiresAt,
              no_expiry: news.noExpiry,
              overlap_seconds: toSeconds(news.overlap),
            }),
          );
          return {
            tokenId: rotated.id,
            orgId,
            regionId: rotated.region_id,
            name: rotated.name ?? undefined,
            expiresAt: rotated.expires_at ?? undefined,
            createdAt: rotated.created_at,
            token: rotated.token,
            rotation: news.rotation,
          };
        }
        const orphaned =
          byId ??
          ((yield* isOwnedName(id, name, false, 100))
            ? yield* findProxyTokenByName(orgId, regionId, name)
            : undefined);
        if (orphaned !== undefined) {
          yield* cpAuth(
            regions
              .deleteRegionProxyToken({
                org_id: orgId,
                region_id: regionId,
                proxy_token_id: orphaned.id,
              })
              .pipe(Effect.catchTag("NotFound", () => Effect.void)),
          );
        }

        const created = yield* cpAuth(
          regions.createRegionProxyToken({
            org_id: orgId,
            region_id: regionId,
            name,
            expires_at: news.expiresAt,
            no_expiry: news.noExpiry,
          }),
        );
        const token = created.token;
        return {
          tokenId: created.id,
          orgId,
          regionId: created.region_id,
          name: created.name ?? undefined,
          expiresAt: created.expires_at ?? undefined,
          createdAt: created.created_at,
          token,
          rotation: news.rotation,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          regions
            .deleteRegionProxyToken({
              org_id: output.orgId,
              region_id: output.regionId,
              proxy_token_id: output.tokenId,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
