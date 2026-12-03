import * as ec2 from "@distilled.cloud/aws/ec2";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";

/**
 * The SSE connect attachment can't be accepted: it doesn't exist in this
 * account and Region, isn't an SSE connect attachment, or ended in a state
 * other than `available`.
 */
export class TransitGatewaySseConnectAttachmentNotAcceptable extends Data.TaggedError(
  "TransitGatewaySseConnectAttachmentNotAcceptable",
)<{
  readonly message: string;
  readonly transitGatewayAttachmentId: string;
  readonly state: string | undefined;
}> {}

export interface TransitGatewaySseConnectAttachmentAccepterProps {
  /**
   * ID of the transit gateway attachment to accept (`tgw-attach-…`), as
   * reported by the SSE connect owner's
   * `AWS.NetworkManager.SseConnectTransitGatewayAttachment`. Changing it
   * replaces the accepter.
   */
  transitGatewayAttachmentId: string;
}

export interface TransitGatewaySseConnectAttachmentAccepter extends Resource<
  "AWS.EC2.TransitGatewaySseConnectAttachmentAccepter",
  TransitGatewaySseConnectAttachmentAccepterProps,
  {
    /** ID of the accepted transit gateway attachment. */
    transitGatewayAttachmentId: string;
    /** ID of the transit gateway the SSE connect is attached to. */
    transitGatewayId: string | undefined;
    /** Account that owns the transit gateway. */
    transitGatewayOwnerId: string | undefined;
    /** Account that owns the SSE connect. */
    resourceOwnerId: string | undefined;
    /** State of the attachment at the end of the deploy. */
    state: ec2.TransitGatewayAttachmentState;
  },
  never,
  Providers
> {}

/**
 * Accepts an SSE connect attachment to a transit gateway you own. When
 * another account attaches its SSE connect to a transit gateway you shared
 * with it through AWS RAM, the attachment waits in `pendingAcceptance` until
 * you accept it. Deploy this with the transit gateway owner's credentials, in
 * the transit gateway's Region.
 *
 * Destroying the accepter leaves the attachment in place: the SSE connect
 * owner deletes it.
 *
 * ### Accepting an attachment
 * **Example:** Accept an SSE connect attachment
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const accepted = yield* AWS.EC2.TransitGatewaySseConnectAttachmentAccepter("AcceptEgress", {
 *   transitGatewayAttachmentId: "tgw-attach-0123456789abcdef0",
 * });
 * ```
 *
 * @resource
 */
export const TransitGatewaySseConnectAttachmentAccepter =
  Resource<TransitGatewaySseConnectAttachmentAccepter>(
    "AWS.EC2.TransitGatewaySseConnectAttachmentAccepter",
  );

/**
 * Bounded wait (~5 min) for an accepted attachment to become `available`.
 *
 * Explicitly typed: inlining `Effect.repeat` in provider lifecycle code can
 * widen the provider layer to `unknown` in declaration emit.
 *
 * @internal
 */
const untilAccepted = <E, R>(
  self: Effect.Effect<ec2.TransitGatewayAttachment | undefined, E, R>,
): Effect.Effect<ec2.TransitGatewayAttachment | undefined, E, R> =>
  self.pipe(
    Effect.repeat({
      schedule: Schedule.fixed("5 seconds"),
      until: (live) =>
        live === undefined ||
        (live.State !== "pendingAcceptance" &&
          live.State !== "pending" &&
          live.State !== "initiating" &&
          live.State !== "modifying"),
      times: 60,
    }),
  );

export const TransitGatewaySseConnectAttachmentAccepterProvider = () =>
  Provider.effect(
    TransitGatewaySseConnectAttachmentAccepter,
    Effect.gen(function* () {
      const observe = (transitGatewayAttachmentId: string) =>
        ec2
          .describeTransitGatewayAttachments({
            TransitGatewayAttachmentIds: [transitGatewayAttachmentId],
          })
          .pipe(
            Effect.map((r) =>
              r.TransitGatewayAttachments?.find(
                (attachment) =>
                  attachment.ResourceType === "sse-connect" &&
                  attachment.State !== "deleted" &&
                  attachment.State !== "deleting",
              ),
            ),
            Effect.catchTag("InvalidTransitGatewayAttachmentID.NotFound", () => Effect.undefined),
          );

      const attrsOf = (live: ec2.TransitGatewayAttachment) => ({
        transitGatewayAttachmentId: live.TransitGatewayAttachmentId!,
        transitGatewayId: live.TransitGatewayId,
        transitGatewayOwnerId: live.TransitGatewayOwnerId,
        resourceOwnerId: live.ResourceOwnerId,
        state: live.State ?? "available",
      });

      return TransitGatewaySseConnectAttachmentAccepter.Provider.of({
        stables: ["transitGatewayAttachmentId", "transitGatewayId"],
        // An acceptance isn't a resource of its own to enumerate; the
        // attachment belongs to the SSE connect owner.
        list: () => Effect.succeed([]),
        read: Effect.fn(function* ({ olds, output }) {
          const attachmentId =
            output?.transitGatewayAttachmentId ?? olds?.transitGatewayAttachmentId;
          if (attachmentId === undefined) return undefined;
          const live = yield* observe(attachmentId);
          // Only an accepted attachment is this resource's doing.
          return live?.State === "available" ? attrsOf(live) : undefined;
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if (olds.transitGatewayAttachmentId !== news.transitGatewayAttachmentId) {
            return { action: "replace" } as const;
          }
        }),
        // Existence-only: observe, accept if it is still waiting, and wait
        // for the attachment to become available.
        reconcile: Effect.fn(function* ({ news, session }) {
          const attachmentId = news.transitGatewayAttachmentId;
          let live = yield* observe(attachmentId);
          if (live?.State === "pendingAcceptance") {
            yield* ec2.acceptTransitGatewaySseConnectAttachment({
              TransitGatewayAttachmentId: attachmentId,
            });
          }
          live = yield* untilAccepted(observe(attachmentId));
          if (live?.State !== "available") {
            return yield* new TransitGatewaySseConnectAttachmentNotAcceptable({
              message: `SSE connect attachment ${attachmentId} is ${
                live?.State ?? "missing"
              }, expected available`,
              transitGatewayAttachmentId: attachmentId,
              state: live?.State,
            });
          }
          yield* session.note(attachmentId);
          return attrsOf(live);
        }),
        // The attachment belongs to the SSE connect owner, who deletes it.
        delete: () => Effect.void,
      });
    }),
  );
