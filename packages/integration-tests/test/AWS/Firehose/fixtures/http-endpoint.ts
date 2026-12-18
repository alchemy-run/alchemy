import * as AWS from "@alchemy.run/aws";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/**
 * A Firehose HTTP endpoint the test stack owns: a Lambda function URL that
 * stores every delivery request in a bucket, so a test can read back what
 * Firehose sent (the access key header, the encoding, the records).
 */
export class HttpCollector extends AWS.Lambda.Function<AWS.Lambda.Function>()(
  "FirehoseHttpCollector",
) {}

export class CollectorBucket extends Context.Service<CollectorBucket, AWS.S3.Bucket>()(
  "CollectorBucket",
) {}

export const CollectorBucketLive = Layer.effect(
  CollectorBucket,
  AWS.S3.Bucket("FirehoseCollectorBucket", { forceDestroy: true }),
);

/** What the collector stores per delivery request, under `received/`. */
export interface CollectedRequest {
  accessKey: string | undefined;
  contentEncoding: string | undefined;
  /** The request body, base64. */
  body: string;
}

export const HttpCollectorLive = HttpCollector.make(
  {
    main: import.meta.url,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const bucket = yield* CollectorBucket;
    const putObject = yield* AWS.S3.PutObject(bucket);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (request.method !== "POST") {
          return yield* HttpServerResponse.json({ ok: true });
        }
        const requestId = request.headers["x-amz-firehose-request-id"] ?? "unknown";
        const collected: CollectedRequest = {
          accessKey: request.headers["x-amz-firehose-access-key"],
          contentEncoding: request.headers["content-encoding"],
          body: Buffer.from(yield* request.arrayBuffer).toString("base64"),
        };
        yield* putObject({
          Key: `received/${requestId}.json`,
          Body: JSON.stringify(collected),
          ContentType: "application/json",
        });
        // The response Firehose requires: the request's id and a timestamp.
        return yield* HttpServerResponse.json({
          requestId,
          timestamp: yield* Clock.currentTimeMillis,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.provideMerge(AWS.S3.PutObjectHttp, CollectorBucketLive))),
).pipe(Layer.provideMerge(CollectorBucketLive));

export default HttpCollectorLive;
