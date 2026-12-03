import * as AWS from "@alchemy.run/aws";
import {
  SseConnect,
  SseConnectAttachment,
  SseConnectTransitGatewayAttachment,
} from "@alchemy.run/aws/NetworkManager";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as networkmanager from "@distilled.cloud/aws/networkmanager";
import * as Effect from "effect/Effect";
import { expectDeployFails } from "../../lookup.ts";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:networkmanager", "live"];

// An account has one SSE connect per SSE provider; serialize with the
// SseConnect suite, which creates the same one.
const exclusive = "aws:networkmanager:sse-connect:cisco";

// The attachment lifecycles need an SSE connect that reaches `AVAILABLE`,
// which takes a subscription with the SSE provider (see SseConnect.test.ts).
// Alchemy has no transit gateway or Cloud WAN core network resource yet, so
// they run against ones the account already has.
const transitGatewayArn = process.env.AWS_TEST_TRANSIT_GATEWAY_ARN;
const coreNetworkId = process.env.AWS_TEST_CORE_NETWORK_ID;

const sseConnect = SseConnect("Egress", {
  sseVendor: "CISCO",
  sseRegions: ["us-east-1", "us-west-2"],
  sseLicenseModel: "BRING_YOUR_OWN_LICENSE",
});

// Ungated: attaching to an SSE connect that doesn't exist is refused with
// ResourceNotFoundException, so nothing is created.
test.provider(
  "a transit gateway attachment to a missing SSE connect is refused",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* AWS.AWSEnvironment.current;
      yield* expectDeployFails(
        stack.deploy(
          SseConnectTransitGatewayAttachment("MissingSse", {
            sseConnectId: "sse-connect-0123456789abcdef0",
            transitGatewayArn: `arn:aws:ec2:us-east-1:${accountId}:transit-gateway/tgw-0123456789abcdef0`,
          }),
        ),
        ["SSE Connect sse-connect-0123456789abcdef0 not found"],
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a core network attachment to a missing SSE connect is refused",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* AWS.AWSEnvironment.current;
      yield* expectDeployFails(
        stack.deploy(
          SseConnectAttachment("MissingCoreNetwork", {
            coreNetworkId: "core-network-0123456789abcdef0",
            sseConnectArn: `arn:aws:networkmanager::${accountId}:sse-connect/sse-connect-0123456789abcdef0`,
          }),
        ),
        ["SSE Connect sse-connect-0123456789abcdef0 not found"],
      );
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "accepting an attachment that doesn't exist fails",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      yield* expectDeployFails(
        stack.deploy(
          AWS.EC2.TransitGatewaySseConnectAttachmentAccepter("AcceptMissing", {
            transitGatewayAttachmentId: "tgw-attach-0123456789abcdef0",
          }),
        ),
        ["TransitGatewaySseConnectAttachmentNotAcceptable"],
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 120_000 },
);

test.provider.skipIf(!process.env.AWS_TEST_SSE_CONNECT || !transitGatewayArn)(
  "attach a transit gateway, update tags, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (attachmentTags: Record<string, string>) =>
        Effect.gen(function* () {
          const sse = yield* sseConnect;
          const attachment = yield* SseConnectTransitGatewayAttachment("EgressTgw", {
            sseConnectId: sse.sseConnectId,
            transitGatewayArn: transitGatewayArn!,
            tags: attachmentTags,
          });
          // Same account, so the attachment is already accepted; the accepter
          // observes it as available.
          const accepted = yield* AWS.EC2.TransitGatewaySseConnectAttachmentAccepter("Accept", {
            transitGatewayAttachmentId: attachment.transitGatewayAttachmentId.as<string>(),
          });
          return { sse, attachment, accepted };
        });

      const first = yield* stack.deploy(program({ env: "test" }));
      expect(first.attachment.sseConnectTransitGatewayAttachmentId).toMatch(
        /^sse-connect-tgw-attach-/,
      );
      expect(first.attachment.state).toBe("AVAILABLE");
      expect(first.accepted.state).toBe("available");

      // Out-of-band, through both APIs.
      const live = yield* networkmanager.getSseConnectTransitGatewayAttachment({
        SseConnectTransitGatewayAttachmentId: first.attachment.sseConnectTransitGatewayAttachmentId,
      });
      expect(live.SseConnectTransitGatewayAttachment?.SseConnectId).toBe(first.sse.sseConnectId);
      expect(live.SseConnectTransitGatewayAttachment?.TransitGatewayArn).toBe(transitGatewayArn);
      expect(
        live.SseConnectTransitGatewayAttachment?.Tags?.find((tag) => tag.Key === "env")?.Value,
      ).toBe("test");
      const underlying = yield* ec2.describeTransitGatewayAttachments({
        TransitGatewayAttachmentIds: [first.attachment.transitGatewayAttachmentId!],
      });
      expect(underlying.TransitGatewayAttachments?.[0]?.ResourceType).toBe("sse-connect");

      const second = yield* stack.deploy(program({ env: "prod" }));
      expect(second.attachment.sseConnectTransitGatewayAttachmentId).toBe(
        first.attachment.sseConnectTransitGatewayAttachmentId,
      );
      const retagged = yield* networkmanager.getSseConnectTransitGatewayAttachment({
        SseConnectTransitGatewayAttachmentId: first.attachment.sseConnectTransitGatewayAttachmentId,
      });
      expect(
        retagged.SseConnectTransitGatewayAttachment?.Tags?.find((tag) => tag.Key === "env")?.Value,
      ).toBe("prod");

      const plan = yield* stack.plan(program({ env: "prod" }));
      expect(plan.resources.EgressTgw?.action).toBe("noop");

      yield* stack.destroy();
      const remaining = yield* networkmanager.listSseConnectTransitGatewayAttachments({});
      expect(
        remaining.SseConnectTransitGatewayAttachments.filter(
          (attachment) =>
            attachment.SseConnectTransitGatewayAttachmentId ===
              first.attachment.sseConnectTransitGatewayAttachmentId &&
            attachment.State !== "DELETED" &&
            attachment.State !== "DELETING",
        ),
      ).toEqual([]);
    }),
  { tags, timeout: 1_500_000, exclusive },
);

test.provider.skipIf(!process.env.AWS_TEST_SSE_CONNECT || !coreNetworkId)(
  "attach a core network, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const sse = yield* sseConnect;
        const attachment = yield* SseConnectAttachment("EgressCoreNetwork", {
          coreNetworkId: coreNetworkId!,
          sseConnectArn: sse.sseConnectArn,
        });
        return { sse, attachment };
      });

      const first = yield* stack.deploy(program);
      expect(first.attachment.attachmentId).toMatch(/^attachment-/);

      const live = yield* networkmanager.getSseConnectAttachment({
        AttachmentId: first.attachment.attachmentId,
      });
      expect(live.SseConnectAttachment?.SseConnectArn).toBe(first.sse.sseConnectArn);
      expect(live.SseConnectAttachment?.Attachment?.CoreNetworkId).toBe(coreNetworkId);

      const plan = yield* stack.plan(program);
      expect(plan.resources.EgressCoreNetwork?.action).toBe("noop");

      yield* stack.destroy();
      const gone = yield* networkmanager
        .getSseConnectAttachment({ AttachmentId: first.attachment.attachmentId })
        .pipe(
          Effect.map((r) => r.SseConnectAttachment?.Attachment?.State),
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE")),
        );
      expect(["GONE", "DELETING"]).toContain(gone);
    }),
  { tags, timeout: 1_500_000, exclusive },
);
