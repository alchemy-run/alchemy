import * as AWS from "@alchemy.run/aws";
import { DeliveryStream } from "@alchemy.run/aws/Firehose";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Firehose from "@distilled.cloud/aws/firehose";
import * as iam from "@distilled.cloud/aws/iam";
import * as S3 from "@distilled.cloud/aws/s3";
import type { Input } from "alchemy/Input";
import type { Output } from "alchemy/Output";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import HttpCollectorLive, {
  CollectorBucket,
  HttpCollector,
  type CollectedRequest,
} from "./fixtures/http-endpoint.ts";

const { test } = Test.make({ providers: AWS.providers() });

describe.concurrent.skipIf(!!process.env.FAST)(
  "AWS.Firehose.DeliveryStream",
  { tags: ["provider:aws", "provider:aws:firehose", "provider:aws:s3", "live"] },
  () => {
    test.provider(
      "create DirectPut stream to S3, update destination settings, destroy",
      (stack) =>
        Effect.gen(function* () {
          // Reconcile away any partial deployment left by a crashed prior run.
          yield* stack.destroy();

          const initial = yield* stack.deploy(
            Effect.gen(function* () {
              const bucket = yield* AWS.S3.Bucket("FirehoseTestBucket", { forceDestroy: true });
              const stream = yield* DeliveryStream("TestDeliveryStream", {
                destination: { bucketArn: bucket.bucketArn },
                tags: { Environment: "test" },
              });
              return { bucket, stream };
            }),
          );

          expect(initial.stream.deliveryStreamName).toBeDefined();
          expect(initial.stream.deliveryStreamStatus).toEqual("ACTIVE");
          expect(initial.stream.deliveryStreamType).toEqual("DirectPut");
          expect(initial.stream.bucketArn).toEqual(initial.bucket.bucketArn);
          expect(initial.stream.roleArn).toContain(":role/");
          expect(initial.stream.roleName).toBeDefined();
          // AWS defaults applied when no buffering hints are provided.
          expect(initial.stream.bufferingIntervalInSeconds).toEqual(300);
          expect(initial.stream.bufferingSizeInMBs).toEqual(5);
          expect(initial.stream.compressionFormat).toEqual("UNCOMPRESSED");
          // No SSE configured — a never-encrypted stream reports DISABLED (or
          // no encryption configuration at all).
          expect(initial.stream.encryptionStatus ?? "DISABLED").toEqual("DISABLED");

          // Out-of-band verification via distilled.
          const described = yield* Firehose.describeDeliveryStream({
            DeliveryStreamName: initial.stream.deliveryStreamName,
          });
          const description = described.DeliveryStreamDescription;
          expect(description.DeliveryStreamStatus).toEqual("ACTIVE");
          expect(description.DeliveryStreamType).toEqual("DirectPut");
          expect(description.Destinations[0]?.ExtendedS3DestinationDescription?.BucketARN).toEqual(
            initial.bucket.bucketArn,
          );

          // Ownership + user tags.
          const tags = yield* Firehose.listTagsForDeliveryStream({
            DeliveryStreamName: initial.stream.deliveryStreamName,
          });
          const tagKeys = tags.Tags.map((tag) => tag.Key);
          expect(tagKeys).toContain("alchemy::stack");
          expect(tagKeys).toContain("alchemy::stage");
          expect(tagKeys).toContain("alchemy::id");
          expect(tags.Tags).toContainEqual({ Key: "Environment", Value: "test" });

          // Update destination settings in place (UpdateDestination path) and
          // enable SSE (StartDeliveryStreamEncryption path) in the same step.
          const updated = yield* stack.deploy(
            Effect.gen(function* () {
              const bucket = yield* AWS.S3.Bucket("FirehoseTestBucket", { forceDestroy: true });
              const stream = yield* DeliveryStream("TestDeliveryStream", {
                destination: {
                  bucketArn: bucket.bucketArn,
                  prefix: "events/",
                  errorOutputPrefix: "errors/",
                  bufferingInterval: "60 seconds",
                  bufferingSizeInMBs: 1,
                  compressionFormat: "GZIP",
                },
                encryption: { keyType: "AWS_OWNED_CMK" },
                tags: { Environment: "production", Team: "platform" },
              });
              return { bucket, stream };
            }),
          );

          // Same physical stream — updated in place, not replaced.
          expect(updated.stream.deliveryStreamName).toEqual(initial.stream.deliveryStreamName);
          expect(updated.stream.prefix).toEqual("events/");
          expect(updated.stream.errorOutputPrefix).toEqual("errors/");
          expect(updated.stream.bufferingIntervalInSeconds).toEqual(60);
          expect(updated.stream.bufferingSizeInMBs).toEqual(1);
          expect(updated.stream.compressionFormat).toEqual("GZIP");
          // SSE converged to ENABLED with the AWS-owned CMK.
          expect(updated.stream.encryptionStatus).toEqual("ENABLED");
          expect(updated.stream.encryptionKeyType).toEqual("AWS_OWNED_CMK");

          const updatedDescription = yield* Firehose.describeDeliveryStream({
            DeliveryStreamName: initial.stream.deliveryStreamName,
          });
          const s3Description =
            updatedDescription.DeliveryStreamDescription.Destinations[0]
              ?.ExtendedS3DestinationDescription;
          expect(s3Description?.Prefix).toEqual("events/");
          expect(s3Description?.BufferingHints.IntervalInSeconds).toEqual(60);
          expect(s3Description?.BufferingHints.SizeInMBs).toEqual(1);
          expect(s3Description?.CompressionFormat).toEqual("GZIP");

          // Updated tags converged.
          const updatedTags = yield* Firehose.listTagsForDeliveryStream({
            DeliveryStreamName: initial.stream.deliveryStreamName,
          });
          expect(updatedTags.Tags).toContainEqual({ Key: "Environment", Value: "production" });
          expect(updatedTags.Tags).toContainEqual({ Key: "Team", Value: "platform" });

          // Out-of-band SSE verification via distilled.
          expect(
            updatedDescription.DeliveryStreamDescription.DeliveryStreamEncryptionConfiguration
              ?.Status,
          ).toEqual("ENABLED");

          // Remove encryption — the StopDeliveryStreamEncryption path.
          const decrypted = yield* stack.deploy(
            Effect.gen(function* () {
              const bucket = yield* AWS.S3.Bucket("FirehoseTestBucket", { forceDestroy: true });
              const stream = yield* DeliveryStream("TestDeliveryStream", {
                destination: {
                  bucketArn: bucket.bucketArn,
                  prefix: "events/",
                  errorOutputPrefix: "errors/",
                  bufferingInterval: "60 seconds",
                  bufferingSizeInMBs: 1,
                  compressionFormat: "GZIP",
                },
                tags: { Environment: "production", Team: "platform" },
              });
              return { bucket, stream };
            }),
          );
          // Same physical stream — SSE disabled in place.
          expect(decrypted.stream.deliveryStreamName).toEqual(initial.stream.deliveryStreamName);
          expect(decrypted.stream.encryptionStatus ?? "DISABLED").toEqual("DISABLED");
          expect(decrypted.stream.encryptionKeyType).toBeUndefined();

          yield* stack.destroy();

          yield* assertDeliveryStreamDeleted(initial.stream.deliveryStreamName);

          // The synthesized IAM role is cleaned up with the stream.
          const roleResult = yield* iam
            .getRole({ RoleName: initial.stream.roleName! })
            .pipe(Effect.result);
          expect(Result.isFailure(roleResult)).toBe(true);
        }),
      { tags: ["provider:aws:iam"], timeout: 420_000 },
    );

    test.provider(
      "replaces the stream when a Kinesis source is added",
      (stack) =>
        Effect.gen(function* () {
          // Reconcile away any partial deployment left by a crashed prior run.
          yield* stack.destroy();

          // Keep the bucket AND the kinesis stream deployed across both steps —
          // replacing a resource while simultaneously removing a dependency
          // deadlocks the engine.
          const initial = yield* stack.deploy(
            Effect.gen(function* () {
              const bucket = yield* AWS.S3.Bucket("FirehoseSourceBucket", { forceDestroy: true });
              const source = yield* AWS.Kinesis.Stream("FirehoseSourceStream");
              const stream = yield* DeliveryStream("SourcedDeliveryStream", {
                destination: { bucketArn: bucket.bucketArn },
              });
              return { bucket, source, stream };
            }),
          );

          expect(initial.stream.deliveryStreamType).toEqual("DirectPut");

          const replaced = yield* stack.deploy(
            Effect.gen(function* () {
              const bucket = yield* AWS.S3.Bucket("FirehoseSourceBucket", { forceDestroy: true });
              const source = yield* AWS.Kinesis.Stream("FirehoseSourceStream");
              const stream = yield* DeliveryStream("SourcedDeliveryStream", {
                source: { kinesisStreamArn: source.streamArn },
                destination: { bucketArn: bucket.bucketArn },
              });
              return { bucket, source, stream };
            }),
          );

          // Source change is a replacement — new physical stream.
          expect(replaced.stream.deliveryStreamName).not.toEqual(initial.stream.deliveryStreamName);
          expect(replaced.stream.deliveryStreamType).toEqual("KinesisStreamAsSource");
          expect(replaced.stream.kinesisStreamArn).toEqual(replaced.source.streamArn);

          const described = yield* Firehose.describeDeliveryStream({
            DeliveryStreamName: replaced.stream.deliveryStreamName,
          });
          expect(
            described.DeliveryStreamDescription.Source?.KinesisStreamSourceDescription
              ?.KinesisStreamARN,
          ).toEqual(replaced.source.streamArn);

          // The replaced (old) stream is deleted by the engine.
          yield* assertDeliveryStreamDeleted(initial.stream.deliveryStreamName);

          yield* stack.destroy();

          yield* assertDeliveryStreamDeleted(replaced.stream.deliveryStreamName);
        }),
      { tags: ["provider:aws:kinesis"], timeout: 420_000 },
    );

    // A stack with the collector (a Lambda function URL the stack owns) and a
    // delivery stream. `httpEndpoint` is given the collector's URL; without
    // it the stream delivers to the bucket.
    const collectorStack = <R>(
      httpEndpoint: (
        url: Output<string>,
      ) => Effect.Effect<Input<AWS.Firehose.HttpEndpointDestinationProps> | undefined, never, R>,
    ) =>
      Effect.gen(function* () {
        const collector = yield* HttpCollector;
        const collected = yield* CollectorBucket;
        const backup = yield* AWS.S3.Bucket("FirehoseBackupBucket", { forceDestroy: true });
        const url = collector.functionUrl.as<string>();
        const stream = yield* DeliveryStream("HttpDeliveryStream", {
          destination: { bucketArn: backup.bucketArn },
          httpEndpoint: yield* httpEndpoint(url),
        });
        return { stream, backup, collected, url };
      }).pipe(Effect.provide(HttpCollectorLive));

    class NotDeliveredYet extends Data.TaggedError("NotDeliveredYet") {}

    // Put a record on the stream and wait for the collector to store a request
    // carrying `accessKey`. Firehose treats buffering as a hint, so allow two
    // minutes.
    const deliverWith = Effect.fn(function* ({
      deliveryStreamName,
      bucketName,
      accessKey,
    }: {
      deliveryStreamName: string;
      bucketName: string;
      accessKey: string;
    }) {
      const find = Effect.gen(function* () {
        yield* Firehose.putRecord({
          DeliveryStreamName: deliveryStreamName,
          Record: { Data: new TextEncoder().encode(`${accessKey}\n`) },
        });
        const listing = yield* S3.listObjectsV2({ Bucket: bucketName, Prefix: "received/" });
        for (const object of listing.Contents ?? []) {
          if (object.Key === undefined) continue;
          const got = yield* S3.getObject({ Bucket: bucketName, Key: object.Key });
          const text = yield* Stream.mkString(Stream.decodeText(got.Body!)).pipe(
            Effect.catch(() => Effect.fail(new NotDeliveredYet())),
          );
          const request = JSON.parse(text) as CollectedRequest;
          if (request.accessKey === accessKey) return request;
        }
        return yield* new NotDeliveredYet();
      });
      return yield* find.pipe(
        Effect.retry({
          while: (e) => e._tag === "NotDeliveredYet",
          schedule: Schedule.max([Schedule.fixed("10 seconds"), Schedule.recurs(12)]),
        }),
      );
    });

    const describeHttp = Effect.fn(function* (deliveryStreamName: string) {
      const described = yield* Firehose.describeDeliveryStream({
        DeliveryStreamName: deliveryStreamName,
      });
      return described.DeliveryStreamDescription.Destinations[0];
    });

    test.provider(
      "delivers to an HTTP endpoint and updates its settings in place",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const v1 = collectorStack((url) =>
            Effect.succeed({
              url,
              accessKey: Redacted.make("key-one"),
              bufferingInterval: "0 seconds",
              bufferingSizeInMBs: 1,
            }),
          );
          const initial = yield* stack.deploy(v1);
          expect(initial.stream.httpEndpointUrl).toEqual(initial.url);
          expect(initial.stream.bucketArn).toEqual(initial.backup.bucketArn);

          // Out-of-band: an HTTP endpoint destination with the defaults.
          const created = yield* describeHttp(initial.stream.deliveryStreamName);
          const http = created?.HttpEndpointDestinationDescription;
          expect(created?.ExtendedS3DestinationDescription).toBeUndefined();
          expect(reveal(http?.EndpointConfiguration?.Url)).toEqual(initial.url);
          expect(http?.RequestConfiguration?.ContentEncoding ?? "NONE").toEqual("NONE");
          expect(http?.S3BackupMode).toEqual("FailedDataOnly");
          expect(http?.BufferingHints?.IntervalInSeconds).toEqual(0);
          expect(http?.S3DestinationDescription?.BucketARN).toEqual(initial.backup.bucketArn);

          // Unchanged props plan nothing.
          const unchanged = yield* stack.plan(v1);
          expect(unchanged.resources.HttpDeliveryStream?.action).toEqual("noop");

          // The endpoint receives the records, with the access key.
          const first = yield* deliverWith({
            deliveryStreamName: initial.stream.deliveryStreamName,
            bucketName: initial.collected.bucketName,
            accessKey: "key-one",
          });
          expect(first.contentEncoding).toBeUndefined();
          expect(Buffer.from(first.body, "base64").toString("utf8")).toContain('"records"');

          // Change endpoint settings and the access key.
          const v2 = collectorStack((url) =>
            Effect.succeed({
              url,
              name: "collector",
              accessKey: Redacted.make("key-two"),
              contentEncoding: "GZIP",
              bufferingInterval: "0 seconds",
              bufferingSizeInMBs: 2,
              s3BackupMode: "AllData",
            }),
          );
          const planned = yield* stack.plan(v2);
          expect(planned.resources.HttpDeliveryStream?.action).toEqual("update");
          const updated = yield* stack.deploy(v2);
          // Same physical stream.
          expect(updated.stream.deliveryStreamName).toEqual(initial.stream.deliveryStreamName);

          const changed = (yield* describeHttp(initial.stream.deliveryStreamName))
            ?.HttpEndpointDestinationDescription;
          expect(changed?.EndpointConfiguration?.Name).toEqual("collector");
          expect(changed?.RequestConfiguration?.ContentEncoding).toEqual("GZIP");
          expect(changed?.S3BackupMode).toEqual("AllData");
          expect(changed?.BufferingHints?.SizeInMBs).toEqual(2);

          expect((yield* stack.plan(v2)).resources.HttpDeliveryStream?.action).toEqual("noop");

          // Firehose never returns the key; the endpoint shows it changed.
          const second = yield* deliverWith({
            deliveryStreamName: initial.stream.deliveryStreamName,
            bucketName: initial.collected.bucketName,
            accessKey: "key-two",
          });
          expect(second.contentEncoding).toEqual("gzip");

          yield* stack.destroy();
          yield* assertDeliveryStreamDeleted(initial.stream.deliveryStreamName);
        }),
      { tags: ["provider:aws:lambda"], timeout: 600_000 },
    );

    test.provider(
      "replaces an S3 stream when an HTTP endpoint is added",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const s3Only = collectorStack(() => Effect.succeed(undefined));
          const initial = yield* stack.deploy(s3Only);
          expect(initial.stream.httpEndpointUrl).toBeUndefined();
          expect(
            (yield* describeHttp(initial.stream.deliveryStreamName))
              ?.ExtendedS3DestinationDescription?.BucketARN,
          ).toEqual(initial.backup.bucketArn);

          // Add the endpoint, with its key in Secrets Manager.
          const withEndpoint = collectorStack((url) =>
            Effect.gen(function* () {
              const secret = yield* AWS.SecretsManager.Secret("CollectorKey", {
                secretString: Redacted.make(JSON.stringify({ api_key: "key-from-secret" })),
              });
              return {
                url,
                secretArn: secret.secretArn,
                bufferingInterval: "0 seconds",
                bufferingSizeInMBs: 1,
              };
            }),
          );
          const planned = yield* stack.plan(withEndpoint);
          // Firehose can't change a stream's destination type.
          expect(planned.resources.HttpDeliveryStream?.action).toEqual("replace");
          const switched = yield* stack.deploy(withEndpoint);
          expect(switched.stream.deliveryStreamName).not.toEqual(initial.stream.deliveryStreamName);
          expect(switched.stream.httpEndpointUrl).toEqual(switched.url);
          yield* assertDeliveryStreamDeleted(initial.stream.deliveryStreamName);

          const destination = yield* describeHttp(switched.stream.deliveryStreamName);
          expect(destination?.ExtendedS3DestinationDescription).toBeUndefined();
          expect(
            destination?.HttpEndpointDestinationDescription?.SecretsManagerConfiguration?.Enabled,
          ).toBe(true);
          expect((yield* stack.plan(withEndpoint)).resources.HttpDeliveryStream?.action).toEqual(
            "noop",
          );

          // The auto-created role can read the secret: the key arrives.
          yield* deliverWith({
            deliveryStreamName: switched.stream.deliveryStreamName,
            bucketName: switched.collected.bucketName,
            accessKey: "key-from-secret",
          });

          yield* stack.destroy();
          yield* assertDeliveryStreamDeleted(switched.stream.deliveryStreamName);
        }),
      { tags: ["provider:aws:lambda", "provider:aws:secretsmanager"], timeout: 600_000 },
    );

    class DeliveryStreamStillExists extends Data.TaggedError("DeliveryStreamStillExists") {}

    const assertDeliveryStreamDeleted = Effect.fn(function* (deliveryStreamName: string) {
      yield* Firehose.describeDeliveryStream({ DeliveryStreamName: deliveryStreamName }).pipe(
        Effect.flatMap(() => Effect.fail(new DeliveryStreamStillExists())),
        Effect.retry({
          while: (e: { _tag: string }) => e._tag === "DeliveryStreamStillExists",
          schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(40)]),
        }),
        Effect.catchTag("ResourceNotFoundException", () => Effect.void),
      );
    });
  },
);
