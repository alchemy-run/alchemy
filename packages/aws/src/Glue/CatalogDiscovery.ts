import type { Credentials } from "@distilled.cloud/aws/Credentials";
import * as glue from "@distilled.cloud/aws/glue";
import type { Region } from "@distilled.cloud/aws/Region";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";

/**
 * Whether business context and search is turned on for the Data Catalog.
 */
export type CatalogDiscoveryMode = "OPTED_IN" | "OPTED_OUT";

export interface CatalogDiscoveryProps {
  /**
   * Whether business context and search is turned on for the Glue Data
   * Catalog. Set `OPTED_OUT` to keep the resource in the stack while the
   * feature is off.
   * @default "OPTED_IN"
   */
  mode?: CatalogDiscoveryMode;
}

export interface CatalogDiscovery extends Resource<
  "AWS.Glue.CatalogDiscovery",
  CatalogDiscoveryProps,
  {
    /**
     * The catalog discovery mode after reconciliation.
     */
    mode: CatalogDiscoveryMode;
    /**
     * The mode observed before this stack first managed the setting. Destroy
     * restores it, so a catalog that was already opted in stays opted in.
     */
    priorMode: CatalogDiscoveryMode;
  },
  never,
  Providers
> {}

/**
 * The catalog discovery mode of the Glue Data Catalog: whether business
 * context and search is turned on for the catalog in this account and
 * Region.
 *
 * This is an account setting that always exists, not a discrete resource.
 * Deploying it sets the mode, and destroying it restores the mode the
 * account had before the stack first managed it.
 *
 * ### Turning on catalog discovery
 * **Example:** Opt the Data Catalog in
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const discovery = yield* AWS.Glue.CatalogDiscovery("Discovery");
 * ```
 *
 * **Example:** Keep the resource but opt out
 * ```typescript
 * const discovery = yield* AWS.Glue.CatalogDiscovery("Discovery", {
 *   mode: "OPTED_OUT",
 * });
 * ```
 *
 * @resource
 */
export const CatalogDiscovery = Resource<CatalogDiscovery>("AWS.Glue.CatalogDiscovery");

/**
 * Raised when Glue reports problems with the change to the catalog discovery
 * mode, including the work it runs in the background after the change.
 */
export class CatalogDiscoveryChangeFailed extends Data.TaggedError("CatalogDiscoveryChangeFailed")<{
  message: string;
  mode: CatalogDiscoveryMode;
  errors: { code: string | undefined; message: string | undefined }[];
}> {}

type GlueRequirements = Credentials | Region | HttpClient.HttpClient;

const modeOf = (mode: glue.CatalogDiscoveryMode | undefined): CatalogDiscoveryMode =>
  mode === "OPTED_IN" ? "OPTED_IN" : "OPTED_OUT";

const readMode: Effect.Effect<
  CatalogDiscoveryMode,
  glue.GetCatalogDiscoveryError,
  GlueRequirements
> = glue.getCatalogDiscovery({}).pipe(Effect.map((r) => modeOf(r.Mode)));

/**
 * One idempotent convergence step shared by reconcile and delete-restore:
 * observe the live mode and change it only on a delta, or when the last
 * change failed (Glue reruns a failed change when the same mode is put
 * again). A `ConflictException` means an earlier change is still running,
 * so the put is retried on a bounded schedule. Explicitly typed so the
 * conditional types of `Effect.retry` never leak into the provider layer's
 * declaration emit.
 */
const convergeTo = (
  desired: CatalogDiscoveryMode,
): Effect.Effect<
  CatalogDiscoveryMode,
  glue.GetCatalogDiscoveryError | glue.PutCatalogDiscoveryError | CatalogDiscoveryChangeFailed,
  GlueRequirements
> =>
  Effect.gen(function* () {
    const observed = yield* glue.getCatalogDiscovery({});
    if (modeOf(observed.Mode) === desired && (observed.Errors ?? []).length === 0) {
      return desired;
    }
    const changed = yield* glue.putCatalogDiscovery({ Mode: desired }).pipe(
      Effect.retry({
        while: (e) => e._tag === "ConflictException",
        schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(8)]),
      }),
    );
    const errors = changed.Errors ?? [];
    if (errors.length > 0) {
      return yield* new CatalogDiscoveryChangeFailed({
        message: `changing catalog discovery to ${desired} failed: ${errors
          .map((e) => `${e.ErrorCode}: ${e.ErrorMessage}`)
          .join("; ")}`,
        mode: desired,
        errors: errors.map((e) => ({ code: e.ErrorCode, message: e.ErrorMessage })),
      });
    }
    return modeOf(changed.Mode);
  });

export const CatalogDiscoveryProvider = () =>
  Provider.effect(
    CatalogDiscovery,
    Effect.gen(function* () {
      return CatalogDiscovery.Provider.of({
        // Account setting: deleting only restores the prior mode, so nuke
        // must not toggle it.
        nuke: { singleton: true },
        stables: ["priorMode"],
        // No enumeration API. The setting is always present as account
        // configuration, never a discrete listable resource.
        list: () => Effect.succeed([]),
        read: Effect.fn(function* ({ output }) {
          const mode = yield* readMode;
          return { mode, priorMode: output?.priorMode ?? mode };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Capture the mode from before this stack managed the setting
          // exactly once, so destroy can restore it.
          const priorMode = output?.priorMode ?? (yield* readMode);
          const mode = yield* convergeTo(news.mode ?? "OPTED_IN");
          yield* session.note(`catalog discovery ${mode}`);
          return { mode, priorMode };
        }),
        delete: Effect.fn(function* ({ output, session }) {
          const mode = yield* convergeTo(output.priorMode);
          yield* session.note(`catalog discovery restored to ${mode}`);
        }),
      });
    }),
  );
