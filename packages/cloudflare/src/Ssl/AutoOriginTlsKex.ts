import * as ssl from "@distilled.cloud/cloudflare/ssl";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Providers } from "../Providers.ts";
import { listAllZones } from "../Zone/lookup.ts";

const TypeId = "Cloudflare.Ssl.AutoOriginTlsKex" as const;
type TypeId = typeof TypeId;

export type AutoOriginTlsKexProps = {
  /**
   * Zone whose Auto-Origin TLS KEX setting is managed. Stable — changing
   * the zone triggers a replacement (the old zone's setting is restored to
   * the value it had before Alchemy managed it).
   */
  zoneId: string;
  /**
   * Whether Cloudflare automatically selects the key-exchange algorithm
   * (KEX) for connections to the zone's origin. When enabled, Cloudflare
   * chooses the strongest KEX the origin supports instead of using the
   * zone's fixed origin TLS setting.
   *
   * Mutable — patched in place.
   */
  enabled: boolean;
};

export type AutoOriginTlsKexAttributes = {
  /** Zone the setting belongs to. */
  zoneId: string;
  /** Whether Auto-Origin TLS KEX is currently enabled for the zone. */
  enabled: boolean;
  /**
   * The value the setting had before Alchemy first patched it. Restored
   * on destroy, so deleting the resource puts the zone back the way it
   * was found.
   */
  initialEnabled: boolean;
};

export type AutoOriginTlsKex = Resource<
  TypeId,
  AutoOriginTlsKexProps,
  AutoOriginTlsKexAttributes,
  never,
  Providers
>;

/**
 * The Auto-Origin TLS KEX setting of a Cloudflare zone
 * (`/zones/{zone_id}/settings/auto_origin_tls_kex`).
 *
 * Auto-Origin TLS KEX is a zone singleton — the setting always exists
 * (Cloudflare enables it by default for new zones), so this resource never
 * creates or deletes anything physical. Reconcile patches the setting when
 * the observed value differs from the desired one; destroy restores the
 * value the setting had before Alchemy first managed it (captured as
 * `initialEnabled`).
 * ### Managing Auto-Origin TLS KEX
 * **Example:** Enable Auto-Origin TLS KEX
 * ```typescript
 * yield* Cloudflare.Ssl.AutoOriginTlsKex("OriginKex", {
 *   zoneId: zone.zoneId,
 *   enabled: true,
 * });
 * ```
 *
 * **Example:** Disable Auto-Origin TLS KEX
 * ```typescript
 * yield* Cloudflare.Ssl.AutoOriginTlsKex("OriginKex", {
 *   zoneId: zone.zoneId,
 *   enabled: false,
 * });
 * ```
 *
 * @see https://developers.cloudflare.com/ssl/origin-configuration/automatic-key-exchange/
 *
 * @resource
 * @product SSL/TLS
 * @category SSL/TLS & Certificates
 */
export const AutoOriginTlsKex = Resource<AutoOriginTlsKex>(TypeId);

/**
 * Returns true if the given value is an AutoOriginTlsKex resource.
 */
export const isAutoOriginTlsKex = (value: unknown): value is AutoOriginTlsKex =>
  Predicate.hasProperty(value, "Type") && value.Type === TypeId;

export const AutoOriginTlsKexProvider = () =>
  Provider.succeed(AutoOriginTlsKex, {
    nuke: { singleton: true },
    stables: ["zoneId", "initialEnabled"],

    list: Effect.fn(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      // No account-wide API for this zone singleton — enumerate every
      // zone in the account and read its setting (every zone has one).
      const allZones = yield* listAllZones(accountId);
      const rows = yield* Effect.forEach(
        allZones.map((zone) => zone.id),
        (zoneId) =>
          ssl.getAutoOriginTlsKex({ zoneId }).pipe(
            Effect.map((observed) => ({
              zoneId,
              enabled: observed.enabled,
              // Observed value is the pre-management value at adoption.
              initialEnabled: observed.enabled,
            })),
            // Plan-gated or partial zones reject the route; skip them.
            Effect.catchTag("InvalidRoute", () => Effect.undefined),
          ),
        { concurrency: 10 },
      );
      return rows.filter((row): row is AutoOriginTlsKexAttributes => row !== undefined);
    }),

    diff: Effect.fn(function* ({ olds, news, output }) {
      // news is Input<Props> during plan — only compare once resolved.
      if (!isResolved(news)) return undefined;
      // zoneId is the resource's identity; it is Input<string>, so
      // compare only once both sides are concrete.
      const oldZoneId =
        output?.zoneId ?? (typeof olds?.zoneId === "string" ? olds.zoneId : undefined);
      if (oldZoneId !== undefined && typeof news.zoneId === "string" && oldZoneId !== news.zoneId) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ output, olds }) {
      const zoneId = output?.zoneId ?? (olds?.zoneId as string | undefined);
      if (!zoneId) return undefined;
      const observed = yield* ssl.getAutoOriginTlsKex({ zoneId }).pipe(
        // Zone deleted out-of-band — the setting is gone with it.
        Effect.catchTag("InvalidRoute", () => Effect.undefined),
      );
      if (observed === undefined) return undefined;
      const enabled = observed.enabled;
      // Auto-Origin TLS KEX is a singleton that always exists with a
      // Cloudflare default — there is nothing to "own", so a cold read
      // adopts freely (never `Unowned`). The observed value at adoption
      // time becomes the `initialEnabled` restored on destroy.
      const initialEnabled = output !== undefined ? output.initialEnabled : enabled;
      return { zoneId, enabled, initialEnabled };
    }),

    reconcile: Effect.fn(function* ({ news, output }) {
      // Inputs have been resolved to concrete strings by Plan.
      const zoneId = news.zoneId as string;

      // 1. Observe — the setting always exists; read its live value.
      const observed = yield* ssl.getAutoOriginTlsKex({ zoneId });
      const enabled = observed.enabled;

      // 2. Capture — the pre-management value, restored on destroy.
      //    `output` (including an adoption read) already carries it;
      //    otherwise this is our first touch and the observed value is
      //    the zone's original.
      const initialEnabled = output !== undefined ? output.initialEnabled : enabled;

      // 3. Sync — patch only when the observed value differs.
      if (enabled === news.enabled) {
        return { zoneId, enabled, initialEnabled };
      }
      const patched = yield* ssl.editAutoOriginTlsKex({
        zoneId,
        enabled: news.enabled,
      });
      return { zoneId, enabled: patched.enabled, initialEnabled };
    }),

    delete: Effect.fn(function* ({ output }) {
      const { zoneId, initialEnabled } = output;
      // Observe — if the zone itself is gone, so is the setting.
      const observed = yield* ssl
        .getAutoOriginTlsKex({ zoneId })
        .pipe(Effect.catchTag("InvalidRoute", () => Effect.undefined));
      if (observed === undefined) return;
      // Restore the pre-management value; skip the call when it already
      // matches (idempotent re-delete after a crashed run).
      if (observed.enabled === initialEnabled) return;
      yield* ssl
        .editAutoOriginTlsKex({ zoneId, enabled: initialEnabled })
        .pipe(Effect.catchTag("InvalidRoute", () => Effect.void));
    }),
  });
