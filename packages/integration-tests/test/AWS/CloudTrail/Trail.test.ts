import * as crypto from "node:crypto";
import * as AWS from "@alchemy.run/aws";
import {
  Trail,
  type TrailAdvancedEventSelector,
  type TrailInsightSelector,
} from "@alchemy.run/aws/CloudTrail";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { LogGroup } from "@alchemy.run/aws/Logs/LogGroup";
import { Bucket } from "@alchemy.run/aws/S3/Bucket";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudtrail from "@distilled.cloud/aws/cloudtrail";
import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as iam from "@distilled.cloud/aws/iam";
import * as s3 from "@distilled.cloud/aws/s3";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// Ungated typed-error probe: prove the distilled error union carries the
// not-found tag this provider's read/delete paths depend on. Runs in every
// CI pass at near-zero cost.
test.provider(
  "getTrail on a nonexistent trail fails with TrailNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        cloudtrail.getTrail({ Name: "alchemy-nonexistent-trail-probe" }),
      );
      expect(error._tag).toBe("TrailNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:cloudtrail", "live"] },
);

const trailLogsBucket = (bucketName: string, accountId: string, trailArn: string) =>
  Bucket("TrailLogs", {
    bucketName,
    forceDestroy: true,
    policy: [
      {
        Effect: "Allow",
        Principal: { Service: "cloudtrail.amazonaws.com" },
        Action: ["s3:GetBucketAcl"],
        Resource: `arn:aws:s3:::${bucketName}`,
        Condition: { StringEquals: { "aws:SourceArn": trailArn } },
      },
      {
        Effect: "Allow",
        Principal: { Service: "cloudtrail.amazonaws.com" },
        Action: ["s3:PutObject"],
        // Cover both the default `AWSLogs/...` path and the
        // `audit/AWSLogs/...` path used after the s3KeyPrefix
        // update below. Still constrained by aws:SourceArn.
        Resource: [
          `arn:aws:s3:::${bucketName}/AWSLogs/${accountId}/*`,
          `arn:aws:s3:::${bucketName}/audit/AWSLogs/${accountId}/*`,
        ],
        Condition: {
          StringEquals: {
            "s3:x-amz-acl": "bucket-owner-full-control",
            "aws:SourceArn": trailArn,
          },
        },
      },
    ],
  });

// Trail and bucket names must be known before deploy (the bucket policy
// references the trail ARN), so derive them from the stage: two users or
// worktrees never share a trail or bucket.
const trailNames = (stage: string, suffix: string, accountId: string) =>
  Effect.sync(() => {
    const hash = crypto.createHash("sha256").update(`${stage}:${suffix}`).digest("hex").slice(0, 8);
    return {
      // Trail names allow no adjacent `_`/`-`, so collapse the stage's separators.
      trailName: `alchemy-test-${suffix}-${stage.replace(/[^A-Za-z0-9]+/g, "-")}`.slice(0, 128),
      bucketName: `alchemy-test-${suffix}-${accountId}-${hash}`,
    };
  });

test.provider(
  "create trail with S3 bucket + policy, update settings and logging, delete",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { accountId, region } = yield* AWSEnvironment.current;
      // The trail ARN is deterministic, so the bucket policy can reference
      // it before the trail exists (no circular dependency).
      const { trailName, bucketName } = yield* trailNames(stack.stage, "ct-logs", accountId);
      const trailArn = `arn:aws:cloudtrail:${region}:${accountId}:trail/${trailName}`;

      const make = (props: {
        isLogging?: boolean;
        includeGlobalServiceEvents?: boolean;
        s3KeyPrefix?: string;
        tags?: Record<string, string>;
        advancedEventSelectors?: TrailAdvancedEventSelector[];
        insightSelectors?: TrailInsightSelector[];
      }) =>
        Effect.gen(function* () {
          const bucket = yield* trailLogsBucket(bucketName, accountId, trailArn);
          const trail = yield* Trail("Audit", {
            trailName,
            s3BucketName: bucket.bucketName,
            ...props,
          });
          return { trail };
        });

      // 1. Create — logging on by default.
      const { trail } = yield* stack.deploy(make({ tags: { fixture: "cloudtrail-trail" } }));
      expect(trail.trailName).toBe(trailName);
      expect(trail.trailArn).toBe(trailArn);
      expect(trail.homeRegion).toBe(region);
      expect(trail.s3BucketName).toBe(bucketName);
      expect(trail.isLogging).toBe(true);

      // Out-of-band verification via distilled.
      const observed = yield* cloudtrail.getTrail({ Name: trailName });
      expect(observed.Trail?.TrailARN).toBe(trailArn);
      expect(observed.Trail?.S3BucketName).toBe(bucketName);
      expect(observed.Trail?.IncludeGlobalServiceEvents).toBe(true);
      expect(observed.Trail?.IsMultiRegionTrail).toBe(false);
      const status = yield* cloudtrail.getTrailStatus({ Name: trailArn });
      expect(status.IsLogging).toBe(true);
      const tags = yield* cloudtrail.listTags({ ResourceIdList: [trailArn] });
      const tagRecord = Object.fromEntries(
        (tags.ResourceTagList?.[0]?.TagsList ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(tagRecord.fixture).toBe("cloudtrail-trail");
      expect(tagRecord["alchemy::id"]).toBe("Audit");

      // 2. Sync event + Insights selectors while logging is still on.
      const { trail: withSelectors } = yield* stack.deploy(
        make({
          tags: { fixture: "cloudtrail-trail" },
          advancedEventSelectors: [
            {
              name: "Management events",
              fieldSelectors: [{ field: "eventCategory", equals: ["Management"] }],
            },
          ],
          insightSelectors: [{ insightType: "ApiCallRateInsight" }],
        }),
      );
      expect(withSelectors.trailArn).toBe(trailArn);
      const selectors = yield* cloudtrail.getEventSelectors({ TrailName: trailArn });
      expect(selectors.AdvancedEventSelectors?.[0]?.Name).toBe("Management events");
      const insights = yield* cloudtrail.getInsightSelectors({ TrailName: trailArn });
      expect((insights.InsightSelectors ?? []).map((s) => s.InsightType)).toContain(
        "ApiCallRateInsight",
      );

      // 3. Update in place — stop logging, flip settings, swap tags,
      // disable Insights (`[]`). Omitted event selectors stay untouched.
      const { trail: updated } = yield* stack.deploy(
        make({
          isLogging: false,
          includeGlobalServiceEvents: false,
          s3KeyPrefix: "audit",
          tags: { team: "security" },
          insightSelectors: [],
        }),
      );
      expect(updated.trailArn).toBe(trail.trailArn);
      expect(updated.isLogging).toBe(false);

      const observedAfter = yield* cloudtrail.getTrail({ Name: trailName });
      expect(observedAfter.Trail?.IncludeGlobalServiceEvents).toBe(false);
      expect(observedAfter.Trail?.S3KeyPrefix).toBe("audit");
      const statusAfter = yield* cloudtrail.getTrailStatus({ Name: trailArn });
      expect(statusAfter.IsLogging).toBe(false);
      const tagsAfter = yield* cloudtrail.listTags({ ResourceIdList: [trailArn] });
      const tagRecordAfter = Object.fromEntries(
        (tagsAfter.ResourceTagList?.[0]?.TagsList ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(tagRecordAfter.team).toBe("security");
      expect(tagRecordAfter.fixture).toBeUndefined();
      expect(tagRecordAfter["alchemy::id"]).toBe("Audit");

      // Insights disabled: reads back as the typed InsightNotEnabledException
      // (or an empty list, depending on propagation).
      const insightsAfter = yield* cloudtrail.getInsightSelectors({ TrailName: trailArn }).pipe(
        Effect.map((r) => r.InsightSelectors ?? []),
        Effect.catchTag("InsightNotEnabledException", () =>
          Effect.succeed([] as cloudtrail.InsightSelector[]),
        ),
      );
      expect(insightsAfter).toEqual([]);
      // Omitted event selectors were left untouched by the update.
      const selectorsAfter = yield* cloudtrail.getEventSelectors({ TrailName: trailArn });
      expect(selectorsAfter.AdvancedEventSelectors?.[0]?.Name).toBe("Management events");

      // 4. Delete — trail deletion is synchronous.
      yield* stack.destroy();
      const gone = yield* Effect.flip(cloudtrail.getTrail({ Name: trailName }));
      expect(gone._tag).toBe("TrailNotFoundException");
    }),
  {
    tags: ["provider:aws", "provider:aws:cloudtrail", "provider:aws:s3", "live"],
    timeout: 240_000,
  },
);

test.provider(
  "rotates the CloudWatch Logs delivery role without changing the log group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { accountId, region } = yield* AWSEnvironment.current;
      const { trailName, bucketName } = yield* trailNames(stack.stage, "ct-rotation", accountId);
      const trailArn = `arn:aws:cloudtrail:${region}:${accountId}:trail/${trailName}`;

      const make = (delivery: "original" | "rotated") =>
        Effect.gen(function* () {
          const bucket = yield* trailLogsBucket(bucketName, accountId, trailArn);
          const group = yield* LogGroup("AuditEvents", { retention: "1 day" });
          const logGroupArn = Output.interpolate`${group.logGroupArn}:*`;
          const deliveryRole = (id: string) =>
            Role(id, {
              assumeRolePolicyDocument: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Principal: { Service: "cloudtrail.amazonaws.com" },
                    Action: ["sts:AssumeRole"],
                    Condition: { StringEquals: { "aws:SourceArn": trailArn } },
                  },
                ],
              },
              inlinePolicies: {
                deliver: {
                  Version: "2012-10-17",
                  Statement: [
                    {
                      Effect: "Allow",
                      Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
                      Resource: [
                        Output.interpolate`${group.logGroupArn}:log-stream:${accountId}_CloudTrail_${region}*`,
                      ],
                    },
                  ],
                },
              },
            });
          const original = yield* deliveryRole("OriginalDelivery");
          const rotated = yield* deliveryRole("RotatedDelivery");
          yield* Trail("Audit", {
            trailName,
            s3BucketName: bucket.bucketName,
            s3KeyPrefix: "audit",
            cloudWatchLogsLogGroupArn: logGroupArn,
            cloudWatchLogsRoleArn: (delivery === "original" ? original : rotated).roleArn,
          });
          return {
            logGroupArn,
            logGroupName: group.logGroupName,
            originalArn: original.roleArn,
            originalName: original.roleName,
            rotatedArn: rotated.roleArn,
            rotatedName: rotated.roleName,
          };
        });

      const fixture = yield* stack.deploy(make("original"));
      expect(fixture.rotatedArn).not.toBe(fixture.originalArn);
      const before = (yield* cloudtrail.getTrail({ Name: trailName })).Trail;
      expect(before?.CloudWatchLogsLogGroupArn).toBe(fixture.logGroupArn);
      expect(before?.CloudWatchLogsRoleArn).toBe(fixture.originalArn);
      expect(before?.S3KeyPrefix).toBe("audit");

      yield* stack.deploy(make("rotated"));
      const after = (yield* cloudtrail.getTrail({ Name: trailName })).Trail;
      expect(after?.TrailARN).toBe(trailArn);
      expect(after?.CloudWatchLogsLogGroupArn).toBe(fixture.logGroupArn);
      expect(after?.CloudWatchLogsRoleArn).toBe(fixture.rotatedArn);
      expect(after?.S3KeyPrefix).toBe("audit");

      yield* stack.destroy();

      const gone = yield* Effect.flip(cloudtrail.getTrail({ Name: trailName }));
      expect(gone._tag).toBe("TrailNotFoundException");
      const deletedGroup = yield* logs.describeLogGroups({
        logGroupNamePrefix: fixture.logGroupName,
      });
      expect(deletedGroup.logGroups ?? []).toEqual([]);
      for (const roleName of [fixture.originalName, fixture.rotatedName]) {
        const deleted = yield* Effect.flip(iam.getRole({ RoleName: roleName }));
        expect(deleted._tag).toBe("NoSuchEntityException");
      }
      const deletedBucket = yield* Effect.flip(s3.headBucket({ Bucket: bucketName }));
      expect(deletedBucket._tag).toBe("NotFound");
    }),
  {
    tags: [
      "provider:aws",
      "provider:aws:cloudtrail",
      "provider:aws:iam",
      "provider:aws:logs",
      "provider:aws:s3",
      "live",
    ],
    timeout: 240_000,
  },
);
