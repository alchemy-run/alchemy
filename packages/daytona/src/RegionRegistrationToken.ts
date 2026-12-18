import * as regions from "@distilled.cloud/daytona/v2/regions";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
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

/** A region, by id. Accepts a `Daytona.Region` or `{ regionId }`. */
export type RegionTokenTargetRef = { readonly regionId: string } | string;

export interface RegionRegistrationTokenProps {
  /** Organization the region belongs to. Defaults to the credentials' org. Changing replaces. */
  organization?: Ref<OrganizationRef>;
  /** Private region to enroll runners into (`Daytona.Region`, `{ regionId }`, or ID). Changing replaces. */
  region: Ref<RegionTokenTargetRef>;
  /** Token display name (1-100 chars). If omitted, generated from stack, stage, and logical ID. Changing replaces. */
  name?: string;
  /** Maximum number of runners this token can enroll (1-1000, default 100). Changing replaces. */
  maxUses?: number;
  /**
   * Token lifetime (300 s to 30 days, default 7 days). Changing replaces.
   * A deploy in its last day (or the last half of a shorter lifetime), or
   * after the token has enrolled `maxUses` runners, mints a fresh token.
   */
  expiresIn?: Duration.Input;
}

export interface RegionRegistrationTokenAttributes {
  /** Registration token ID. */
  tokenId: string;
  /** Organization ID. */
  orgId: string;
  /** Region ID. */
  regionId: string;
  /** Display name. */
  name: string;
  /** Maximum runner enrollments allowed. */
  maxUses: number;
  /** Number of runners enrolled so far. */
  uses: number;
  /** When the token expires. */
  expiresAt: string;
  /** When the token was created. */
  createdAt: string;
  /** Secret enrollment token returned once on creation. */
  token: Redacted.Redacted<string>;
}

export type RegionRegistrationToken = Resource<
  "Daytona.Regions.RegionRegistrationToken",
  RegionRegistrationTokenProps,
  RegionRegistrationTokenAttributes,
  never,
  Providers
>;

/**
 * A runner enrollment token for a private Daytona {@link Region}. Pass the
 * `token` attribute to the runner Helm chart or installer to enroll nodes into
 * the region.
 *
 * ### Creating a Runner Registration Token
 * **Example:** Issue a 10-node enrollment token
 * ```typescript
 * import { PrivateUs } from "./project.ts";
 *
 * export const RunnerToken = Daytona.RegionRegistrationToken("RunnerToken", {
 *   region: PrivateUs,
 *   maxUses: 10,
 *   expiresIn: "7 days",
 * });
 * ```
 *
 * @resource
 * @product Region
 */
export const RegionRegistrationToken = declarable<RegionRegistrationToken>()(
  Resource<RegionRegistrationToken>("Daytona.Regions.RegionRegistrationToken"),
);

/** The longest a deploy waits before expiry to mint a fresh token. */
const RENEW_BEFORE_EXPIRY_MS = 24 * 60 * 60 * 1000;

const resolveRegionId = (ref: Ref<RegionTokenTargetRef>): string => {
  const val = resolved(ref);
  return typeof val === "string" ? val : val.regionId;
};

const cpAuth = withControlPlaneAuth("Daytona.Regions.RegionRegistrationToken", {
  allowOrgKey: true,
});

const findToken = (orgId: string, regionId: string, tokenId: string) =>
  cpAuth(
    regions.listRegionRegistrationTokens.items({ org_id: orgId, region_id: regionId }).pipe(
      Stream.filter((t) => t.id === tokenId),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

const findTokenByName = (orgId: string, regionId: string, name: string) =>
  cpAuth(
    regions.listRegionRegistrationTokens.items({ org_id: orgId, region_id: regionId }).pipe(
      Stream.filter((t) => t.name === name),
      Stream.runHead,
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
    ),
  );

export const RegionRegistrationTokenProvider = () =>
  Provider.effect(
    RegionRegistrationToken,
    Effect.succeed({
      stables: ["tokenId", "orgId", "regionId", "createdAt", "token"],
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (output === undefined) return undefined;
        // Organization and region IDs are stable, so a pending one means it is
        // being created or replaced: mint the token again there.
        const props = news as RegionRegistrationTokenProps;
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
          (news.maxUses !== undefined && news.maxUses !== output.maxUses) ||
          toSeconds(news.expiresIn) !== toSeconds(olds?.expiresIn)
        ) {
          return { action: "replace" } as const;
        }
        // A token that has expired, is about to, or has enrolled all the
        // runners it may enroll can't enroll another: mint a fresh one, so
        // the next runner install (or autoscaled node) still joins.
        const now = yield* Clock.currentTimeMillis;
        const expiresAt = Date.parse(output.expiresAt);
        // Renew in the last day, or the last half of a shorter lifetime, so a
        // one-day token isn't re-minted on every deploy.
        const renewWithin = Math.min(
          RENEW_BEFORE_EXPIRY_MS,
          (expiresAt - Date.parse(output.createdAt)) / 2,
        );
        if (expiresAt - now < renewWithin || output.uses >= output.maxUses) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ output }) {
        if (output === undefined) return undefined;
        const found = yield* findToken(output.orgId, output.regionId, output.tokenId);
        if (found === undefined) return undefined;
        return {
          ...output,
          uses: found.uses,
          expiresAt: found.expires_at,
        };
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const orgId = yield* organizationIdFor(news.organization);
        const regionId = resolveRegionId(news.region);
        const name = yield* resolveName(id, news.name, output?.name, 100);

        const byId =
          output !== undefined ? yield* findToken(orgId, regionId, output.tokenId) : undefined;
        if (byId !== undefined && output !== undefined && Redacted.value(output.token) !== "") {
          return {
            ...output,
            uses: byId.uses,
            expiresAt: byId.expires_at,
          };
        }
        // Clean up either our stale token or an orphaned generated-name token from an interrupted create.
        const orphaned =
          byId ??
          ((yield* isOwnedName(id, name, false, 100))
            ? yield* findTokenByName(orgId, regionId, name)
            : undefined);
        if (orphaned !== undefined) {
          yield* cpAuth(
            regions
              .deleteRegionRegistrationToken({
                org_id: orgId,
                region_id: regionId,
                registration_token_id: orphaned.id,
              })
              .pipe(Effect.catchTag("NotFound", () => Effect.void)),
          );
        }

        const created = yield* cpAuth(
          regions.createRegionRegistrationToken({
            org_id: orgId,
            region_id: regionId,
            name,
            max_uses: news.maxUses,
            expires_in_seconds: toSeconds(news.expiresIn),
          }),
        );
        const token = created.token;
        return {
          tokenId: created.id,
          orgId,
          regionId: created.region_id,
          name: created.name,
          maxUses: created.max_uses,
          uses: created.uses,
          expiresAt: created.expires_at,
          createdAt: created.created_at,
          token,
        };
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* cpAuth(
          regions
            .deleteRegionRegistrationToken({
              org_id: output.orgId,
              region_id: output.regionId,
              registration_token_id: output.tokenId,
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.void)),
        );
      }),
    }),
  );
