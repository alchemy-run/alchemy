import * as AWS from "@alchemy.run/aws";
import * as Binding from "alchemy/Binding";
import * as Gateway from "alchemy/Gateway";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** The bucket the benchmark writes to and reads from. */
export const Objects = AWS.S3.Bucket("GatewayBenchObjects", { forceDestroy: true });

const MIB = 1024 * 1024;
/** The object's size. */
export const SIZE = 16 * MIB;

/**
 * The bucket's endpoint as an origin of the gateway: what a program that
 * speaks HTTP itself is handed. A presigned URL's path and query, sent to
 * it, are forwarded to S3 unchanged.
 */
interface BucketOrigin extends Binding.Service<
  BucketOrigin,
  "Test.BucketOrigin",
  (bucket: AWS.S3.Bucket) => Effect.Effect<{ readonly origin: Effect.Effect<Gateway.Origin> }>
> {}
const BucketOrigin = Binding.Service<BucketOrigin>("Test.BucketOrigin");

const BucketOriginLive = Layer.succeed(
  BucketOrigin,
  Effect.fn(function* (bucket: AWS.S3.Bucket) {
    const name = yield* bucket.bucketName;
    const region = yield* bucket.region;
    const origin = yield* Gateway.proxy(
      "Test.BucketOrigin()",
      Effect.gen(function* () {
        return { url: `https://${yield* name}.s3.${yield* region}.amazonaws.com`, headers: {} };
      }),
    );
    return { origin };
  }),
);

/** The transfers {@link S3Bench} times, one a request (`?op=`). */
export const TRANSFERS = [
  "put",
  "get",
  "presigned",
  "proxied",
  "presigned-put",
  "proxied-put",
] as const;

/** What it answers: the transfer's bytes and milliseconds. */
export interface Timing {
  readonly bytes: number;
  readonly millis: number;
}

const timed = <E, R>(bytes: Effect.Effect<number, E, R>) =>
  Effect.gen(function* () {
    const started = yield* Effect.sync(() => performance.now());
    const count = yield* bytes;
    return { bytes: count, millis: yield* Effect.sync(() => performance.now() - started) };
  });

/** PUT {@link SIZE} bytes to `url`; S3 answers 200 once it has them all. */
const upload = (client: HttpClient.HttpClient, url: string, headers: Record<string, string>) =>
  client
    .execute(
      HttpClientRequest.put(url).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyUint8Array(new Uint8Array(SIZE).fill(7)),
      ),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status === 200
          ? Effect.succeed(SIZE)
          : Effect.flatMap(response.text, (text) =>
              Effect.die(`upload ${response.status}: ${text}`),
            ),
      ),
    );

const count = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  Stream.runFold(
    stream,
    () => 0,
    (bytes, part) => bytes + part.length,
  );

/**
 * One transfer a request (`?op=`): the put and get bindings (through the
 * gateway), a presigned URL (straight to S3), or the same presigned request
 * through the gateway's proxy.
 */
export const benchProgram = Effect.gen(function* () {
  const bucket = yield* Objects;
  const put = yield* AWS.S3.PutObject(bucket);
  const get = yield* AWS.S3.GetObject(bucket);
  const presign = yield* AWS.S3.PresignGetObject(bucket);
  const presignPut = yield* AWS.S3.PresignPutObject(bucket);
  const remote = yield* BucketOrigin(bucket);
  return {
    fetch: Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const request = yield* HttpServerRequest;
      // One transfer a request, named by the query.
      const op = new URL(request.url, "http://bench").searchParams.get("op");
      const transfers = {
        // S3 refuses a body of unknown length, so the object is sent whole.
        put: put({ Key: "bench.bin", Body: new Uint8Array(SIZE).fill(7) }).pipe(Effect.as(SIZE)),
        get: Effect.flatMap(get({ Key: "bench.bin" }), (object) => count(object.Body!)),
        presigned: Effect.flatMap(presign({ Key: "bench.bin" }), (signed) =>
          client.get(signed.url).pipe(Effect.flatMap((response) => count(response.stream))),
        ),
        proxied: Effect.gen(function* () {
          const signed = new URL((yield* presign({ Key: "bench.bin" })).url);
          const origin = yield* remote.origin;
          const response = yield* client.execute(
            HttpClientRequest.get(`${origin.url}${signed.pathname}${signed.search}`).pipe(
              HttpClientRequest.setHeaders(origin.headers),
            ),
          );
          return yield* count(response.stream);
        }),
        // Uploads that skip the binding: straight to S3, and through the proxy.
        "presigned-put": Effect.flatMap(presignPut({ Key: "upload.bin" }), (signed) =>
          upload(client, signed.url, signed.headers),
        ),
        "proxied-put": Effect.gen(function* () {
          const signed = new URL((yield* presignPut({ Key: "upload.bin" })).url);
          const origin = yield* remote.origin;
          return yield* upload(
            client,
            `${origin.url}${signed.pathname}${signed.search}`,
            origin.headers,
          );
        }),
      };
      if (op === null || !Object.hasOwn(transfers, op)) {
        return HttpServerResponse.text(`no transfer ${op}`, { status: 404 });
      }
      return yield* HttpServerResponse.json(
        yield* timed(transfers[op as keyof typeof transfers] as Effect.Effect<number>),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(FetchHttpClient.layer),
      Effect.catchCause((cause) =>
        Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
      ),
    ),
  };
});

/** The bindings the bench calls, over the gateway `gateway` provides. */
export const benchBindings = <E, R>(gateway: Layer.Layer<Gateway.Gateway, E, R>) =>
  Layer.mergeAll(
    AWS.S3.PutObjectHttp,
    AWS.S3.GetObjectHttp,
    AWS.S3.PresignGetObjectHttp,
    AWS.S3.PresignPutObjectHttp,
    BucketOriginLive,
  ).pipe(Layer.provide(gateway));

/** A Lambda function in the bucket's Region whose bindings run in a Lambda Web Function gateway. */
export default class S3Bench extends AWS.Lambda.Function<S3Bench>()(
  "GatewayS3Bench",
  {
    main: import.meta.filename,
    timeout: Duration.minutes(3),
    memorySize: 2048,
    functionUrl: true,
  },
  benchProgram.pipe(Effect.provide(benchBindings(AWS.Lambda.SandboxGateway))),
) {}
