import * as networkmanager from "@distilled.cloud/aws/networkmanager";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, diffTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";

/**
 * An SSE connect ended in the `FAILED` state, or was still changing when the
 * bounded wait ran out.
 */
export class SseConnectNotAvailable extends Data.TaggedError("SseConnectNotAvailable")<{
  readonly message: string;
  readonly sseConnectId: string;
  readonly state: string | undefined;
}> {}

export interface SseConnectProps {
  /**
   * The Security Service Edge (SSE) provider to connect to: `CISCO`,
   * `FORTINET`, `NETSKOPE`, `PALOALTO` or `VERSA`. Case doesn't matter. An
   * account can have one SSE connect per provider. Changing it replaces the
   * SSE connect.
   */
  sseVendor: string;

  /**
   * The AWS Regions the SSE connect reaches the provider from: at least two,
   * and the provider must be available in each one (`ListSSERegions` returns
   * the Regions a provider supports). Updated in place.
   */
  sseRegions: string[];

  /**
   * How the SSE provider subscription is licensed. Changing it replaces the
   * SSE connect.
   */
  sseLicenseModel?: "BRING_YOUR_OWN_LICENSE" | "AWS_MARKETPLACE";

  /**
   * A description of the SSE connect. Updated in place.
   */
  description?: string;

  /**
   * User tags to attach to the SSE connect. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface SseConnect extends Resource<
  "AWS.NetworkManager.SseConnect",
  SseConnectProps,
  {
    /** ID of the SSE connect. */
    sseConnectId: string;
    /** ARN of the SSE connect. */
    sseConnectArn: string;
    /** The SSE provider the SSE connect sends traffic through. */
    sseVendor: string;
    /** The AWS Regions the SSE connect reaches the provider from. */
    sseRegions: string[];
    /** State of the SSE connect at the end of the deploy. */
    state: networkmanager.SseConnectState;
    /**
     * Whether the SSE connect is linked to your account with the SSE
     * provider. Linking is finished on the provider's side, so this is
     * usually `PENDING` right after the first deploy.
     */
    partnerLinkStatus: networkmanager.SseConnectPartnerLinkStatus | undefined;
  },
  never,
  Providers,
  SseConnectLookup
> {}

/**
 * Props for {@link SseConnect.lookup}: find an SSE connect this stack doesn't
 * manage, in the ambient account.
 */
export type SseConnectLookup =
  | {
      /** The id of the existing SSE connect. */
      sseConnectId: string;
    }
  | {
      /** The SSE provider; an account has at most one SSE connect for each. */
      sseVendor: string;
    };

/**
 * An Amazon VPC SSE connect, which sends traffic from a transit gateway or a
 * Cloud WAN core network through a third-party Security Service Edge (SSE)
 * provider for inspection, policy enforcement and internet egress.
 *
 * An account can have one SSE connect per SSE provider, and you need a
 * subscription with that provider (your own license, or one bought through
 * AWS Marketplace). Deleting the SSE connect doesn't cancel the subscription.
 *
 * A new SSE connect stays in `CREATING` while its link to your account with
 * the provider is `PENDING`. The first deploy waits up to ten minutes for it
 * and then fails with `SseConnectNotAvailable`; deploy again once the account
 * is linked. AWS refuses to delete an SSE connect in that state; if the
 * account is never linked, it moves to `FAILED` after an hour or more, and
 * only then can it be destroyed.
 *
 * ### Creating an SSE connect
 * **Example:** Connect to an SSE provider in two Regions
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const sse = yield* AWS.NetworkManager.SseConnect("Egress", {
 *   sseVendor: "CISCO",
 *   sseRegions: ["us-east-1", "us-west-2"],
 * });
 * ```
 *
 * **Example:** Bring your own license
 * ```typescript
 * const sse = yield* AWS.NetworkManager.SseConnect("Egress", {
 *   sseVendor: "CISCO",
 *   sseRegions: ["us-east-1", "us-west-2"],
 *   sseLicenseModel: "BRING_YOUR_OWN_LICENSE",
 *   description: "Internet egress through the SSE provider",
 *   tags: { team: "network" },
 * });
 * ```
 *
 * ### Attaching networks
 * **Example:** Attach a transit gateway
 * ```typescript
 * yield* AWS.NetworkManager.SseConnectTransitGatewayAttachment("EgressTgw", {
 *   sseConnectId: sse.sseConnectId,
 *   transitGatewayArn: "arn:aws:ec2:us-east-1:123456789012:transit-gateway/tgw-0123456789abcdef0",
 * });
 * ```
 *
 * **Example:** Attach a Cloud WAN core network
 * ```typescript
 * yield* AWS.NetworkManager.SseConnectAttachment("EgressCoreNetwork", {
 *   coreNetworkId: "core-network-0123456789abcdef0",
 *   sseConnectArn: sse.sseConnectArn,
 * });
 * ```
 *
 * ### Looking up an existing SSE connect
 * `SseConnect.lookup` references an SSE connect Alchemy doesn't manage
 * (created in the console or by another stack), found by `sseConnectId` or
 * by `sseVendor`. It is read during plan/deploy and never created, updated or
 * deleted.
 *
 * **Example:** Reference the account's SSE connect for a provider
 * ```typescript
 * const sse = AWS.NetworkManager.SseConnect.lookup({ sseVendor: "CISCO" });
 * ```
 *
 * @resource
 */
export const SseConnect = Resource<SseConnect>("AWS.NetworkManager.SseConnect");

/**
 * Bounded wait (~10 min) for an SSE connect to leave `CREATING`/`UPDATING`.
 *
 * Explicitly typed: inlining `Effect.repeat` in provider lifecycle code can
 * widen the provider layer to `unknown` in declaration emit.
 *
 * @internal
 */
const untilSettled = <E, R>(
  self: Effect.Effect<networkmanager.SseConnect | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnect | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) =>
        live === undefined || (live.State !== "CREATING" && live.State !== "UPDATING"),
      times: 120,
    }),
  );

/**
 * Bounded wait (~10 min) for a deleted SSE connect to disappear.
 *
 * @internal
 */
const untilGone = <E, R>(
  self: Effect.Effect<networkmanager.SseConnect | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnect | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) => live === undefined,
      times: 120,
    }),
  );

/**
 * `DeleteSseConnect` and `UpdateSseConnect` conflict while the SSE connect or
 * one of its attachments is still changing; retry on a bounded schedule
 * (~2 min).
 *
 * @internal
 */
const retryConflict = <A, E extends { _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) => e._tag === "ConflictException",
    schedule: Schedule.max([Schedule.fixed("4 seconds"), Schedule.recurs(30)]),
  });

const regionsOf = (live: networkmanager.SseConnect) =>
  (live.SseRegions ?? []).flatMap((region) =>
    region.RegionName !== undefined ? [region.RegionName] : [],
  );

const tagsOf = (tags: networkmanager.Tag[] | undefined) => {
  const record: Record<string, string> = {};
  for (const tag of tags ?? []) {
    if (tag.Key !== undefined && tag.Value !== undefined) record[tag.Key] = tag.Value;
  }
  return record;
};

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

export const SseConnectProvider = () =>
  Provider.effect(
    SseConnect,
    Effect.gen(function* () {
      // A deleted SSE connect lingers in `DELETING`/`DELETED`; both count as
      // missing.
      const isLive = (live: networkmanager.SseConnect | undefined) =>
        live !== undefined && live.State !== "DELETING" && live.State !== "DELETED"
          ? live
          : undefined;

      const observe = (sseConnectId: string) =>
        networkmanager.getSseConnect({ SseConnectId: sseConnectId }).pipe(
          Effect.map((r) => isLive(r.SseConnect)),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      // An account has at most one SSE connect per SSE provider, so the
      // provider name finds it when the id is unknown.
      const findByVendor = (sseVendor: string) =>
        networkmanager.listSseConnects.items({}).pipe(
          Stream.filter(
            (candidate) =>
              candidate.SseVendor?.toUpperCase() === sseVendor.toUpperCase() &&
              isLive(candidate) !== undefined,
          ),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const attrsOf = (live: networkmanager.SseConnect) => ({
        sseConnectId: live.SseConnectId!,
        sseConnectArn: live.SseConnectArn!,
        sseVendor: live.SseVendor!,
        sseRegions: regionsOf(live),
        state: live.State ?? "AVAILABLE",
        partnerLinkStatus: live.PartnerLinkStatus,
      });

      const requireAvailable = Effect.fn(function* (
        sseConnectId: string,
        live: networkmanager.SseConnect | undefined,
      ) {
        if (live?.State === "AVAILABLE") return live;
        return yield* new SseConnectNotAvailable({
          message:
            live?.State === "CREATING" && live.PartnerLinkStatus === "PENDING"
              ? `SSE connect ${sseConnectId} is still CREATING and its ${live.SseVendor} account link is PENDING. Finish linking the account with the SSE provider, then deploy again.`
              : `SSE connect ${sseConnectId} is ${live?.State ?? "missing"}, expected AVAILABLE`,
          sseConnectId,
          state: live?.State,
        });
      });

      return SseConnect.Provider.of({
        stables: ["sseConnectId", "sseConnectArn", "sseVendor"],
        list: () =>
          networkmanager.listSseConnects.items({}).pipe(
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap((candidate) =>
                isLive(candidate) !== undefined &&
                candidate.SseConnectId !== undefined &&
                candidate.SseConnectArn !== undefined &&
                candidate.SseVendor !== undefined
                  ? [attrsOf(candidate)]
                  : [],
              ),
            ),
          ),
        lookup: Effect.fn(function* (props) {
          const live =
            "sseConnectId" in props
              ? yield* observe(props.sseConnectId)
              : yield* findByVendor(props.sseVendor);
          return live ? attrsOf(live) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const live = output?.sseConnectId
            ? yield* observe(output.sseConnectId)
            : olds?.sseVendor !== undefined
              ? yield* findByVendor(olds.sseVendor)
              : undefined;
          if (!live) return undefined;
          const attrs = attrsOf(live);
          return (yield* hasAlchemyTags(id, tagsOf(live.Tags))) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          // The SSE provider and the license model can't be changed.
          if (
            olds.sseVendor.toUpperCase() !== news.sseVendor.toUpperCase() ||
            olds.sseLicenseModel !== news.sseLicenseModel
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // OBSERVE — output is only an id cache; fall back to the provider
          // name so state loss and adoption converge.
          let live = output?.sseConnectId ? yield* observe(output.sseConnectId) : undefined;
          if (!live) live = yield* findByVendor(news.sseVendor);

          // ENSURE — the instance ID is the idempotency token. A conflict is
          // a concurrent create for the same provider; re-observe it.
          if (!live) {
            live = yield* networkmanager
              .createSseConnect({
                SseVendor: news.sseVendor,
                SseRegions: news.sseRegions,
                SseLicenseModel: news.sseLicenseModel,
                Description: news.description,
                Tags: createTagsList(desiredTags),
                ClientToken: instanceId,
              })
              .pipe(
                Effect.map((r) => r.SseConnect),
                Effect.catchTag("ConflictException", () => findByVendor(news.sseVendor)),
              );
          }
          const sseConnectId = live?.SseConnectId ?? output?.sseConnectId ?? id;
          live = yield* requireAvailable(sseConnectId, yield* untilSettled(observe(sseConnectId)));

          // SYNC description and Regions against observed state.
          const regionsChanged = !sameSet(regionsOf(live), news.sseRegions);
          const descriptionChanged = (live.Description ?? "") !== (news.description ?? "");
          if (regionsChanged || descriptionChanged) {
            yield* retryConflict(
              networkmanager.updateSseConnect({
                SseConnectId: sseConnectId,
                SseRegions: regionsChanged ? news.sseRegions : undefined,
                Description: descriptionChanged ? (news.description ?? "") : undefined,
              }),
            );
            live = yield* requireAvailable(
              sseConnectId,
              yield* untilSettled(observe(sseConnectId)),
            );
          }

          // SYNC tags against observed cloud tags.
          const { upsert, removed } = diffTags(tagsOf(live.Tags), desiredTags);
          if (upsert.length > 0) {
            yield* networkmanager.tagResource({
              ResourceArn: live.SseConnectArn!,
              Tags: upsert,
            });
          }
          if (removed.length > 0) {
            yield* networkmanager.untagResource({
              ResourceArn: live.SseConnectArn!,
              TagKeys: removed,
            });
          }

          yield* session.note(sseConnectId);
          return attrsOf(live);
        }),
        delete: Effect.fn(function* ({ output }) {
          // Attachments must be gone first; the engine deletes them before
          // this, but they drain asynchronously, so retry conflicts.
          yield* retryConflict(
            networkmanager.deleteSseConnect({ SseConnectId: output.sseConnectId }),
          ).pipe(
            Effect.asVoid,
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          );
          yield* untilGone(observe(output.sseConnectId));
        }),
      });
    }),
  );
