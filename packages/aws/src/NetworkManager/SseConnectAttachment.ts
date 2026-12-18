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
 * A core network attachment to an SSE connect ended in `FAILED` or
 * `REJECTED`, or was still being created when the bounded wait ran out.
 */
export class SseConnectAttachmentNotAvailable extends Data.TaggedError(
  "SseConnectAttachmentNotAvailable",
)<{
  readonly message: string;
  readonly state: string | undefined;
}> {}

export interface SseConnectAttachmentProps {
  /**
   * ID of the Cloud WAN core network to attach. Changing it replaces the
   * attachment.
   */
  coreNetworkId: string;

  /**
   * ARN of the SSE connect to attach. It must be `AVAILABLE`. Changing it
   * replaces the attachment.
   */
  sseConnectArn: string;

  /**
   * User tags to attach to the attachment. Merged with internal Alchemy
   * tags. A core network policy can use attachment tags to pick the segment
   * or network function group.
   */
  tags?: Record<string, string>;
}

export interface SseConnectAttachment extends Resource<
  "AWS.NetworkManager.SseConnectAttachment",
  SseConnectAttachmentProps,
  {
    /** ID of the attachment. */
    attachmentId: string;
    /** ARN of the attachment. */
    attachmentArn: string;
    /** ID of the attached core network. */
    coreNetworkId: string;
    /** ARN of the attached SSE connect. */
    sseConnectArn: string;
    /** Account that owns the attachment. */
    ownerAccountId: string | undefined;
    /** Segment the core network policy placed the attachment in. */
    segmentName: string | undefined;
    /** Network function group the core network policy placed the attachment in. */
    networkFunctionGroupName: string | undefined;
    /**
     * State at the end of the deploy. `PENDING_ATTACHMENT_ACCEPTANCE` means
     * the core network policy requires the attachment to be accepted.
     */
    state: networkmanager.AttachmentState;
  },
  never,
  Providers
> {}

/**
 * An attachment between an SSE connect and a Cloud WAN core network. A core
 * network uses one attachment to an SSE connect for all of its Regions, so
 * there is no edge location to choose.
 *
 * The attachment propagates default routes (`0.0.0.0/0` and `::/0`) toward
 * the core network. To send traffic to the Security Service Edge (SSE)
 * provider, place the attachment in a network function group and use a
 * `send-to` segment action in the core network policy.
 *
 * ### Attaching a core network
 * **Example:** Attach a core network to an SSE connect
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const sse = yield* AWS.NetworkManager.SseConnect("Egress", {
 *   sseVendor: "CISCO",
 *   sseRegions: ["us-east-1", "us-west-2"],
 * });
 *
 * const attachment = yield* AWS.NetworkManager.SseConnectAttachment("EgressCoreNetwork", {
 *   coreNetworkId: "core-network-0123456789abcdef0",
 *   sseConnectArn: sse.sseConnectArn,
 * });
 * ```
 *
 * **Example:** Tag the attachment for the core network policy
 * ```typescript
 * const attachment = yield* AWS.NetworkManager.SseConnectAttachment("EgressCoreNetwork", {
 *   coreNetworkId: "core-network-0123456789abcdef0",
 *   sseConnectArn: sse.sseConnectArn,
 *   tags: { "network-function-group": "inspection" },
 * });
 * ```
 *
 * @resource
 */
export const SseConnectAttachment = Resource<SseConnectAttachment>(
  "AWS.NetworkManager.SseConnectAttachment",
);

/**
 * Bounded wait (~10 min) for an attachment to leave `CREATING`.
 *
 * Explicitly typed: inlining `Effect.repeat` in provider lifecycle code can
 * widen the provider layer to `unknown` in declaration emit.
 *
 * @internal
 */
const untilCreated = <E, R>(
  self: Effect.Effect<networkmanager.SseConnectAttachment | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnectAttachment | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) => live === undefined || live.Attachment?.State !== "CREATING",
      times: 120,
    }),
  );

/**
 * Bounded wait (~10 min) for a deleted attachment to disappear, so the SSE
 * connect and the core network can be deleted right after.
 *
 * @internal
 */
const untilGone = <E, R>(
  self: Effect.Effect<networkmanager.SseConnectAttachment | undefined, E, R>,
): Effect.Effect<networkmanager.SseConnectAttachment | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) => live === undefined,
      times: 120,
    }),
  );

/**
 * Creating or deleting while the core network or the attachment is still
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

// The API returns no attachment ARN; it shares the core network's partition
// and account: `arn:aws:networkmanager::<account>:attachment/<id>`.
const attachmentArnOf = (attachment: networkmanager.Attachment) =>
  `${attachment.CoreNetworkArn!.split(":").slice(0, 5).join(":")}:attachment/${attachment.AttachmentId!}`;

export const SseConnectAttachmentProvider = () =>
  Provider.effect(
    SseConnectAttachment,
    Effect.gen(function* () {
      // Deleted, failed and rejected attachments can't be reused; they count
      // as missing so reconcile creates a fresh one.
      const isLive = (live: networkmanager.SseConnectAttachment | undefined) =>
        live?.Attachment !== undefined &&
        live.Attachment.State !== "DELETING" &&
        live.Attachment.State !== "FAILED" &&
        live.Attachment.State !== "REJECTED"
          ? live
          : undefined;

      const observe = (attachmentId: string) =>
        networkmanager.getSseConnectAttachment({ AttachmentId: attachmentId }).pipe(
          Effect.map((r) => isLive(r.SseConnectAttachment)),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      // A core network has a single attachment to an SSE connect, found by
      // the SSE connect ARN it records as its resource.
      const findByPair = (coreNetworkId: string, sseConnectArn: string) =>
        networkmanager.listAttachments.items({ CoreNetworkId: coreNetworkId }).pipe(
          Stream.filter(
            (candidate) =>
              candidate.ResourceArn === sseConnectArn &&
              candidate.AttachmentId !== undefined &&
              candidate.State !== "DELETING" &&
              candidate.State !== "FAILED" &&
              candidate.State !== "REJECTED",
          ),
          Stream.runHead,
          Effect.flatMap((found) =>
            found._tag === "Some" ? observe(found.value.AttachmentId!) : Effect.undefined,
          ),
        );

      const attrsOf = (live: networkmanager.SseConnectAttachment) => ({
        attachmentId: live.Attachment!.AttachmentId!,
        attachmentArn: attachmentArnOf(live.Attachment!),
        coreNetworkId: live.Attachment!.CoreNetworkId!,
        sseConnectArn: live.SseConnectArn ?? live.Attachment!.ResourceArn!,
        ownerAccountId: live.Attachment!.OwnerAccountId,
        segmentName: live.Attachment!.SegmentName,
        networkFunctionGroupName: live.Attachment!.NetworkFunctionGroupName,
        state: live.Attachment!.State ?? "AVAILABLE",
      });

      return SseConnectAttachment.Provider.of({
        stables: ["attachmentId", "attachmentArn", "coreNetworkId", "sseConnectArn"],
        // `ListAttachments` has no SSE connect attachment type to filter on,
        // so these are not enumerated account-wide.
        list: () => Effect.succeed([]),
        read: Effect.fn(function* ({ id, olds, output }) {
          const live = output?.attachmentId
            ? yield* observe(output.attachmentId)
            : olds?.coreNetworkId !== undefined && olds.sseConnectArn !== undefined
              ? yield* findByPair(olds.coreNetworkId, olds.sseConnectArn)
              : undefined;
          if (!live) return undefined;
          const attrs = attrsOf(live);
          return (yield* hasAlchemyTags(id, tagsOf(live.Attachment?.Tags)))
            ? attrs
            : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          // Neither end of an attachment can be changed.
          if (
            olds.coreNetworkId !== news.coreNetworkId ||
            olds.sseConnectArn !== news.sseConnectArn
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // OBSERVE — output is only an id cache; fall back to the pair so
          // state loss and adoption converge.
          let live = output?.attachmentId ? yield* observe(output.attachmentId) : undefined;
          if (!live) live = yield* findByPair(news.coreNetworkId, news.sseConnectArn);

          // ENSURE — the instance ID is the idempotency token.
          if (!live) {
            live = yield* retryConflict(
              networkmanager.createSseConnectAttachment({
                CoreNetworkId: news.coreNetworkId,
                SseConnectArn: news.sseConnectArn,
                Tags: createTagsList(desiredTags),
                ClientToken: instanceId,
              }),
            ).pipe(Effect.map((r) => r.SseConnectAttachment));
          }

          const attachmentId = live?.Attachment?.AttachmentId;
          const settled = attachmentId
            ? yield* untilCreated(
                networkmanager
                  .getSseConnectAttachment({ AttachmentId: attachmentId })
                  .pipe(Effect.map((r) => r.SseConnectAttachment)),
              )
            : undefined;
          const state = settled?.Attachment?.State;
          if (
            settled?.Attachment === undefined ||
            state === "CREATING" ||
            state === "FAILED" ||
            state === "REJECTED" ||
            state === "DELETING"
          ) {
            return yield* new SseConnectAttachmentNotAvailable({
              message: `SSE connect attachment ${attachmentId ?? id} is ${state ?? "missing"}`,
              state,
            });
          }

          // SYNC tags against observed cloud tags.
          const attrs = attrsOf(settled);
          const { upsert, removed } = diffTags(tagsOf(settled.Attachment.Tags), desiredTags);
          if (upsert.length > 0) {
            yield* networkmanager.tagResource({
              ResourceArn: attrs.attachmentArn,
              Tags: upsert,
            });
          }
          if (removed.length > 0) {
            yield* networkmanager.untagResource({
              ResourceArn: attrs.attachmentArn,
              TagKeys: removed,
            });
          }

          yield* session.note(attrs.attachmentId);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* retryConflict(
            networkmanager.deleteAttachment({ AttachmentId: output.attachmentId }),
          ).pipe(
            Effect.asVoid,
            Effect.catchTag("ResourceNotFoundException", () => Effect.void),
          );
          yield* untilGone(observe(output.attachmentId));
        }),
      });
    }),
  );
