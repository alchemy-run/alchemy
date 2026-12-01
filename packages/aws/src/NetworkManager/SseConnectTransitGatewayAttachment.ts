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
 * An SSE connect transit gateway attachment ended in `FAILED` or `REJECTED`,
 * or was still changing when the bounded wait ran out.
 */
export class SseConnectTransitGatewayAttachmentNotAvailable extends Data.TaggedError(
  "SseConnectTransitGatewayAttachmentNotAvailable",
)<{
  readonly message: string;
  readonly state: string | undefined;
  readonly reason: string | undefined;
}> {}

export interface SseConnectTransitGatewayAttachmentProps {
  /**
   * ID of the SSE connect to attach. It must be `AVAILABLE`. Changing it
   * replaces the attachment.
   */
  sseConnectId: string;

  /**
   * ARN of the transit gateway to attach. The attachment lives in the
   * transit gateway's Region, which doesn't have to be one of the SSE
   * connect's Regions. Changing it replaces the attachment.
   */
  transitGatewayArn: string;

  /**
   * User tags to attach to the attachment. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface SseConnectTransitGatewayAttachment extends Resource<
  "AWS.NetworkManager.SseConnectTransitGatewayAttachment",
  SseConnectTransitGatewayAttachmentProps,
  {
    /** ID of the SSE connect transit gateway attachment. */
    sseConnectTransitGatewayAttachmentId: string;
    /** ARN of the SSE connect transit gateway attachment. */
    sseConnectTransitGatewayAttachmentArn: string;
    /** ID of the attached SSE connect. */
    sseConnectId: string;
    /** ARN of the attached transit gateway. */
    transitGatewayArn: string;
    /**
     * ID of the underlying EC2 transit gateway attachment (`tgw-attach-…`).
     * Route transit gateway traffic to this id, and pass it to
     * `AWS.EC2.TransitGatewaySseConnectAttachmentAccepter` when another
     * account owns the transit gateway.
     */
    transitGatewayAttachmentId: string | undefined;
    /** Account that owns the attachment. */
    ownerAccountId: string | undefined;
    /**
     * State at the end of the deploy: `AVAILABLE`, or
     * `PENDING_ATTACHMENT_ACCEPTANCE` while the owner of a transit gateway
     * in another account hasn't accepted it yet.
     */
    state: networkmanager.SseConnectTransitGatewayAttachmentState;
  },
  never,
  Providers
> {}

/**
 * An attachment between an SSE connect and a transit gateway, so the transit
 * gateway can route traffic to the Security Service Edge (SSE) provider.
 *
 * The transit gateway can't be changed once attached. When another account
 * owns the transit gateway, the attachment stays in
 * `PENDING_ATTACHMENT_ACCEPTANCE` until that account accepts it.
 *
 * ### Attaching a transit gateway
 * **Example:** Attach a transit gateway to an SSE connect
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const sse = yield* AWS.NetworkManager.SseConnect("Egress", {
 *   sseVendor: "CISCO",
 *   sseRegions: ["us-east-1", "us-west-2"],
 * });
 *
 * const attachment = yield* AWS.NetworkManager.SseConnectTransitGatewayAttachment("EgressTgw", {
 *   sseConnectId: sse.sseConnectId,
 *   transitGatewayArn: "arn:aws:ec2:us-east-1:123456789012:transit-gateway/tgw-0123456789abcdef0",
 * });
 * ```
 *
 * ### Transit gateways in another account
 * **Example:** Accept the attachment from the transit gateway's account
 * ```typescript
 * // deployed with the transit gateway owner's credentials
 * yield* AWS.EC2.TransitGatewaySseConnectAttachmentAccepter("AcceptEgress", {
 *   transitGatewayAttachmentId: "tgw-attach-0123456789abcdef0",
 * });
 * ```
 *
 * @resource
 */
export const SseConnectTransitGatewayAttachment = Resource<SseConnectTransitGatewayAttachment>(
  "AWS.NetworkManager.SseConnectTransitGatewayAttachment",
);

/**
 * Bounded wait (~10 min) for an attachment to leave `CREATING`/`UPDATING`.
 *
 * Explicitly typed: inlining `Effect.repeat` in provider lifecycle code can
 * widen the provider layer to `unknown` in declaration emit.
 *
 * @internal
 */
const untilSettled = <E, R>(
  self: Effect.Effect<networkmanager.SseConnectTransitGatewayAttachment | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnectTransitGatewayAttachment | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) =>
        live === undefined || (live.State !== "CREATING" && live.State !== "UPDATING"),
      times: 120,
    }),
  );

/**
 * Bounded wait (~10 min) for a deleted attachment to disappear, so the SSE
 * connect and the transit gateway can be deleted right after.
 *
 * @internal
 */
const untilGone = <E, R>(
  self: Effect.Effect<networkmanager.SseConnectTransitGatewayAttachment | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnectTransitGatewayAttachment | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) => live === undefined,
      times: 120,
    }),
  );

/**
 * Creating or deleting while the SSE connect or the attachment is still
 * changing conflicts; retry on a bounded schedule (~2 min).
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

const tagsOf = (tags: networkmanager.Tag[] | undefined) => {
  const record: Record<string, string> = {};
  for (const tag of tags ?? []) {
    if (tag.Key !== undefined && tag.Value !== undefined) record[tag.Key] = tag.Value;
  }
  return record;
};

export const SseConnectTransitGatewayAttachmentProvider = () =>
  Provider.effect(
    SseConnectTransitGatewayAttachment,
    Effect.gen(function* () {
      // Deleted, failed and rejected attachments can't be reused; they count
      // as missing so reconcile creates a fresh one.
      const isLive = (live: networkmanager.SseConnectTransitGatewayAttachment | undefined) =>
        live !== undefined &&
        live.State !== "DELETING" &&
        live.State !== "DELETED" &&
        live.State !== "FAILED" &&
        live.State !== "REJECTED"
          ? live
          : undefined;

      const observe = (attachmentId: string) =>
        networkmanager
          .getSseConnectTransitGatewayAttachment({
            SseConnectTransitGatewayAttachmentId: attachmentId,
          })
          .pipe(
            Effect.map((r) => isLive(r.SseConnectTransitGatewayAttachment)),
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );

      const findByPair = (sseConnectId: string, transitGatewayArn: string) =>
        networkmanager.listSseConnectTransitGatewayAttachments
          .items({ SseConnectId: sseConnectId })
          .pipe(
            Stream.filter(
              (candidate) =>
                candidate.TransitGatewayArn === transitGatewayArn &&
                isLive(candidate) !== undefined,
            ),
            Stream.runHead,
            Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
            // The SSE connect itself is gone, so nothing is attached to it.
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );

      const attrsOf = (live: networkmanager.SseConnectTransitGatewayAttachment) => ({
        sseConnectTransitGatewayAttachmentId: live.SseConnectTransitGatewayAttachmentId!,
        sseConnectTransitGatewayAttachmentArn: live.SseConnectTransitGatewayAttachmentArn!,
        sseConnectId: live.SseConnectId!,
        transitGatewayArn: live.TransitGatewayArn!,
        transitGatewayAttachmentId: live.TransitGatewayAttachmentId,
        ownerAccountId: live.OwnerAccountId,
        state: live.State ?? "AVAILABLE",
      });

      return SseConnectTransitGatewayAttachment.Provider.of({
        stables: [
          "sseConnectTransitGatewayAttachmentId",
          "sseConnectTransitGatewayAttachmentArn",
          "sseConnectId",
          "transitGatewayArn",
        ],
        list: () =>
          networkmanager.listSseConnectTransitGatewayAttachments.items({}).pipe(
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap((candidate) =>
                isLive(candidate) !== undefined &&
                candidate.SseConnectTransitGatewayAttachmentId !== undefined &&
                candidate.SseConnectTransitGatewayAttachmentArn !== undefined
                  ? [attrsOf(candidate)]
                  : [],
              ),
            ),
          ),
        read: Effect.fn(function* ({ id, olds, output }) {
          const live = output?.sseConnectTransitGatewayAttachmentId
            ? yield* observe(output.sseConnectTransitGatewayAttachmentId)
            : olds?.sseConnectId !== undefined && olds.transitGatewayArn !== undefined
              ? yield* findByPair(olds.sseConnectId, olds.transitGatewayArn)
              : undefined;
          if (!live) return undefined;
          const attrs = attrsOf(live);
          return (yield* hasAlchemyTags(id, tagsOf(live.Tags))) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          // Neither end of an attachment can be changed.
          if (
            olds.sseConnectId !== news.sseConnectId ||
            olds.transitGatewayArn !== news.transitGatewayArn
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // OBSERVE — output is only an id cache; fall back to the pair so
          // state loss and adoption converge.
          let live = output?.sseConnectTransitGatewayAttachmentId
            ? yield* observe(output.sseConnectTransitGatewayAttachmentId)
            : undefined;
          if (!live) live = yield* findByPair(news.sseConnectId, news.transitGatewayArn);

          // ENSURE — the instance ID is the idempotency token.
          if (!live) {
            live = yield* retryConflict(
              networkmanager.createSseConnectTransitGatewayAttachment({
                SseConnectId: news.sseConnectId,
                TransitGatewayArn: news.transitGatewayArn,
                Tags: createTagsList(desiredTags),
                ClientToken: instanceId,
              }),
            ).pipe(Effect.map((r) => r.SseConnectTransitGatewayAttachment));
          }

          // Wait for AVAILABLE, or for the transit gateway owner's turn.
          const attachmentId = live?.SseConnectTransitGatewayAttachmentId;
          const settled = attachmentId
            ? yield* untilSettled(
                networkmanager
                  .getSseConnectTransitGatewayAttachment({
                    SseConnectTransitGatewayAttachmentId: attachmentId,
                  })
                  .pipe(Effect.map((r) => r.SseConnectTransitGatewayAttachment)),
              )
            : undefined;
          if (
            settled === undefined ||
            (settled.State !== "AVAILABLE" && settled.State !== "PENDING_ATTACHMENT_ACCEPTANCE")
          ) {
            return yield* new SseConnectTransitGatewayAttachmentNotAvailable({
              message: `SSE connect transit gateway attachment ${attachmentId ?? id} is ${
                settled?.State ?? "missing"
              }${settled?.StateReason?.Message ? `: ${settled.StateReason.Message}` : ""}`,
              state: settled?.State,
              reason: settled?.StateReason?.Code,
            });
          }

          // SYNC tags against observed cloud tags.
          const { upsert, removed } = diffTags(tagsOf(settled.Tags), desiredTags);
          if (upsert.length > 0) {
            yield* networkmanager.tagResource({
              ResourceArn: settled.SseConnectTransitGatewayAttachmentArn!,
              Tags: upsert,
            });
          }
          if (removed.length > 0) {
            yield* networkmanager.untagResource({
              ResourceArn: settled.SseConnectTransitGatewayAttachmentArn!,
              TagKeys: removed,
            });
          }

          yield* session.note(settled.SseConnectTransitGatewayAttachmentId!);
          return attrsOf(settled);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* retryConflict(
            networkmanager.deleteSseConnectTransitGatewayAttachment({
              SseConnectTransitGatewayAttachmentId: output.sseConnectTransitGatewayAttachmentId,
            }),
          ).pipe(
            Effect.asVoid,
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          );
          yield* untilGone(observe(output.sseConnectTransitGatewayAttachmentId));
        }),
      });
    }),
  );
