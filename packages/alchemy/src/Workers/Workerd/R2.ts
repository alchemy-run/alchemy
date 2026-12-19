/**
 * The Effect clients over workerd's native R2 binding, shared by every
 * engine whose Workers run on workerd. An engine supplies the binding's
 * name in `env`; nothing here knows where the bucket lives.
 *
 * @internal
 */
import type * as runtime from "@cloudflare/workers-types";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { RuntimeContext } from "../../RuntimeContext.ts";
import { getRawStream } from "../../Util/Stream.ts";

// workerd's `FixedLengthStream`, a global of every Worker.
declare const FixedLengthStream: new (length: number) => TransformStream<Uint8Array, Uint8Array>;

export interface R2Object extends Omit<runtime.R2Object, "writeHttpMetadata"> {
  writeHttpMetadata(headers: Headers): Effect.Effect<void>;
}

export interface ObjectBody extends R2Object {
  get body(): Stream.Stream<Uint8Array, R2Error>;
  /**
   * The platform's own body stream, untouched — for hot paths that hand
   * bytes straight to a `Response` without an Effect stream in between
   * (a `pipeTo` between native streams is zero JS per chunk). Consume
   * EITHER this or `body`, never both. Absent on implementations that
   * have no native stream to offer.
   */
  readonly readable?: ReadableStream<Uint8Array> | undefined;
  get bodyUsed(): boolean;
  arrayBuffer(): Effect.Effect<ArrayBuffer, R2Error>;
  bytes(): Effect.Effect<Uint8Array, R2Error>;
  text(): Effect.Effect<string, R2Error>;
  json<T>(): Effect.Effect<T, R2Error>;
  blob(): Effect.Effect<runtime.Blob, R2Error>;
}

export type GetOptions = runtime.R2GetOptions;
export type PutOptions = runtime.R2PutOptions & {
  contentLength?: number;
};

export type ListOptions = runtime.R2ListOptions;
export type Objects = {
  objects: R2Object[];
  delimitedPrefixes: string[];
} & (
  | {
      truncated: true;
      cursor: string;
    }
  | {
      truncated: false;
    }
);
export type Conditional = runtime.R2Conditional;

/**
 * A failed R2 operation.
 *
 * `code` is R2's error code (see
 * [R2 error codes](https://developers.cloudflare.com/r2/api/error-codes/)) when
 * the failure came from R2 through the Worker binding, e.g. `10001` (internal
 * error), `10043` (service unavailable) or `10058` (too many concurrent reads
 * of one key). It is absent on failures that are not R2's, and on the HTTP
 * clients, which retry transient failures themselves.
 */
export class R2Error extends Data.TaggedError("R2Error")<{
  message: string;
  cause: Error;
  /** R2's error code, when the failure came from R2 over the Worker binding. */
  code?: number;
}> {}

export interface MultipartUpload {
  raw: runtime.R2MultipartUpload;
  readonly key: string;
  readonly uploadId: string;
  uploadPart(
    partNumber: number,
    value: ReadableStream | (ArrayBuffer | ArrayBufferView) | string | Blob,
    options?: UploadPartOptions,
  ): Effect.Effect<UploadedPart, R2Error>;
  abort(): Effect.Effect<void, R2Error>;
  complete(uploadedParts: UploadedPart[]): Effect.Effect<R2Object, R2Error>;
}
export type MultipartOptions = runtime.R2MultipartOptions;
export type UploadedPart = runtime.R2UploadedPart;
export interface UploadPartOptions extends runtime.R2UploadPartOptions {}

/**
 * Failure while minting a presigned URL (`PresignGetObject` /
 * `PresignPutObject`): a malformed URL or header, or a WebCrypto error.
 */

export interface ReadBucketClient {
  raw: Effect.Effect<runtime.R2Bucket, never, RuntimeContext>;
  head(key: string): Effect.Effect<R2Object | null, R2Error, RuntimeContext>;
  get(
    key: string,
    options: GetOptions & {
      onlyIf: runtime.R2Conditional | Headers;
    },
  ): Effect.Effect<ObjectBody | R2Object | null, R2Error, RuntimeContext>;
  get(key: string, options?: GetOptions): Effect.Effect<ObjectBody | null, R2Error, RuntimeContext>;
  list(options?: ListOptions): Effect.Effect<Objects, R2Error, RuntimeContext>;
}

export interface WriteBucketClient {
  put<Err = never>(
    key: string,
    value:
      | ReadableStream
      | ArrayBuffer
      | ArrayBufferView
      | string
      | null
      | Blob
      | Stream.Stream<Uint8Array, Err>,
    options?: PutOptions & {
      onlyIf: Conditional | Headers;
      contentLength?: number;
    },
  ): Effect.Effect<R2Object | null, R2Error | Err, RuntimeContext>;
  put<Err = never>(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
    options?: PutOptions,
  ): Effect.Effect<R2Object, R2Error | Err, RuntimeContext>;
  put<Err = never>(
    key: string,
    value:
      | ReadableStream
      | ArrayBuffer
      | ArrayBufferView
      | string
      | null
      | Blob
      | Stream.Stream<Uint8Array, Err>,
    options: PutOptions & {
      contentLength: number;
    },
  ): Effect.Effect<R2Object, R2Error | Err, RuntimeContext>;
  delete(keys: string | string[]): Effect.Effect<void, R2Error, RuntimeContext>;
  createMultipartUpload(
    key: string,
    options?: MultipartOptions,
  ): Effect.Effect<MultipartUpload, R2Error, RuntimeContext>;
  resumeMultipartUpload(
    key: string,
    uploadId: string,
  ): Effect.Effect<MultipartUpload, R2Error, RuntimeContext>;
}

export interface ReadWriteBucketClient extends ReadBucketClient, WriteBucketClient {}

/**
 * Map an error thrown by the R2 runtime binding to an {@link R2Error}.
 *
 * The Workers runtime throws a plain `Error` whose message ends in R2's code,
 * e.g. `get: We encountered an internal error. Please try again. (10001)`.
 * The code is read from `error.code` when the runtime sets one, otherwise from
 * that trailing `(NNNNN)`.
 */
export const fromRuntimeError = (error: unknown): R2Error => {
  const thrown = (typeof error === "object" && error !== null ? error : {}) as {
    message?: unknown;
    code?: unknown;
  };
  const cause = (typeof thrown.message === "string" ? error : new Error(String(error))) as Error;
  const message = cause.message || "Unknown error";
  const match = /\((\d+)\)\s*$/.exec(message);
  const code = typeof thrown.code === "number" ? thrown.code : match ? Number(match[1]) : undefined;
  return new R2Error({ message, cause, code });
};

/**
 * Helpers shared by both the read and write halves of the binding client.
 *
 * Read-only (`wrapR2Objects`) and write-only (`wrapR2MultipartUpload`) wrappers
 * live in {@link makeRead}/{@link makeWrite} respectively — only the primitives
 * used by both sides are exposed here.
 */
export const makeR2BucketHelpers = (env: Record<string, any>, name: string) => {
  const raw = Effect.sync(() => (env as Record<string, runtime.R2Bucket>)[name]!);
  const tryPromise = <T>(fn: () => Promise<T>): Effect.Effect<T, R2Error> =>
    Effect.tryPromise({
      try: fn,
      catch: fromRuntimeError,
    });

  const use = <T>(fn: (raw: runtime.R2Bucket) => Promise<T>): Effect.Effect<T, R2Error> =>
    raw.pipe(Effect.flatMap((raw) => tryPromise(() => fn(raw))));

  return {
    raw,
    use,
    tryPromise,
    ...makeR2ObjectWrappers(tryPromise, true),
  };
};

/**
 * The `R2Object`/`R2ObjectBody` → Effect-client wrappers, shared by the
 * Worker-binding helpers above and the local platform-proxy helpers
 * (`LocalR2Gateway.ts`), which differ only in how `raw`/`use` obtain the
 * native bucket. Only the Worker binding marks its body stream as native:
 * the local platform proxy has different stream ownership/length semantics.
 */
export const makeR2ObjectWrappers = (
  tryPromise: <T>(fn: () => Promise<T>) => Effect.Effect<T, R2Error>,
  nativeStreams = false,
) => {
  const wrapR2Object = (object: runtime.R2Object): R2Object => ({
    // oxlint-disable-next-line typescript/no-misused-spread -- copies the runtime object's own data fields; its only method is replaced below
    ...object,
    writeHttpMetadata: (headers: Headers) => Effect.sync(() => object.writeHttpMetadata(headers)),
  });
  const wrapR2ObjectBody = (object: runtime.R2ObjectBody): ObjectBody => ({
    ...wrapR2Object(object),
    // Preserve the native stream only on this untouched wrapper. Stream
    // transforms return a new Stream without `raw`, so put cannot bypass them.
    body: Object.assign(
      Stream.fromReadableStream({
        evaluate: () => object.body as any as ReadableStream<Uint8Array<ArrayBufferLike>>,
        onError: fromRuntimeError,
      }),
      nativeStreams ? { raw: object.body } : {},
    ),
    readable: object.body as any as ReadableStream<Uint8Array>,
    bodyUsed: object.bodyUsed,
    arrayBuffer: () => tryPromise(() => object.arrayBuffer()),
    bytes: () => tryPromise(() => object.bytes()),
    text: () => tryPromise(() => object.text()),
    json: <T>() => tryPromise(() => object.json<T>()),
    blob: () => tryPromise(() => object.blob()),
  });

  const isR2ObjectBody = (object: any): object is runtime.R2ObjectBody =>
    object !== null && typeof object === "object" && "body" in object;

  const wrapR2ObjectOrBody = (
    object: runtime.R2Object | runtime.R2ObjectBody | null,
  ): R2Object | ObjectBody | null =>
    object === null
      ? object
      : isR2ObjectBody(object)
        ? wrapR2ObjectBody(object)
        : wrapR2Object(object);

  return {
    wrapR2Object,
    wrapR2ObjectOrBody,
  };
};

/** Build the read half of the binding client. */
export const makeReadR2Client = ({
  raw,
  use,
  wrapR2Object,
  wrapR2ObjectOrBody,
}: ReturnType<typeof makeR2BucketHelpers>): ReadBucketClient => {
  const wrapR2Objects = (objects: runtime.R2Objects): Objects =>
    ({
      objects: objects.objects.map(wrapR2Object),
      delimitedPrefixes: objects.delimitedPrefixes,
      ...("cursor" in objects ? { cursor: objects.cursor } : {}),
      ...("truncated" in objects ? { truncated: objects.truncated } : {}),
    }) as Objects;

  return {
    raw,
    head: (key: string) =>
      use((raw) => raw.head(key)).pipe(
        Effect.map((object) => (object ? wrapR2Object(object) : object)),
      ),
    get: ((key: string, options?: GetOptions) =>
      use((raw) => raw.get(key, options)).pipe(Effect.map(wrapR2ObjectOrBody))) as any,
    list: (options?: ListOptions) =>
      use((raw) => raw.list(options)).pipe(Effect.map(wrapR2Objects)),
  };
};

/** Build the write half of the binding client. */
export const makeWriteR2Client = ({
  raw,
  use,
  tryPromise,
  wrapR2Object,
  wrapR2ObjectOrBody,
}: ReturnType<typeof makeR2BucketHelpers>): WriteBucketClient => {
  const wrapR2MultipartUpload = (upload: runtime.R2MultipartUpload): MultipartUpload => ({
    ...upload,
    raw: upload,
    uploadId: upload.uploadId,
    abort: () => tryPromise(() => upload.abort()),
    complete: (uploadedParts: UploadedPart[]) =>
      tryPromise(() => upload.complete(uploadedParts)).pipe(Effect.map(wrapR2Object)),
    uploadPart: (
      partNumber: number,
      value:
        | ReadableStream
        | ArrayBuffer
        | ArrayBufferView
        | string
        | Blob
        | Stream.Stream<Uint8Array>,
      options?: UploadPartOptions,
    ) =>
      tryPromise(() =>
        upload.uploadPart(
          partNumber,
          Stream.isStream(value) ? value.pipe(Stream.toReadableStream()) : (value as any),
          options,
        ),
      ),
  });

  return {
    // @ts-expect-error
    put: (
      key: string,
      value:
        | ReadableStream
        | ArrayBuffer
        | ArrayBufferView
        | string
        | null
        | Blob
        | Stream.Stream<Uint8Array>,
      options?: PutOptions & {
        onlyIf: Conditional | Headers;
        contentLength?: number;
      },
    ) =>
      use((raw) => {
        if (Stream.isStream(value)) {
          // `contentLength` is ours; everything else (checksums, metadata,
          // conditions) is R2's and must reach it on every path.
          const { contentLength, ...r2Options } = options ?? {};
          const rawStream = getRawStream(value);
          if (rawStream) {
            // Keep explicit length validation without routing native chunks
            // through Effect. Without a hint, R2 uses the native stream's length.
            const readable =
              contentLength === undefined
                ? rawStream
                : rawStream.pipeThrough(new FixedLengthStream(contentLength));
            return raw.put(key, readable as any, r2Options);
          } else if (!contentLength) {
            throw new Error("Content length is required");
          }
          // R2 needs a known length, so the stream is piped through a fixed
          // length stream.
          const readable = Stream.toReadableStream(value).pipeThrough(
            new FixedLengthStream(contentLength),
          );
          return raw.put(key, readable as any, r2Options);
        }
        return raw.put(key, value as any, options);
      }).pipe(Effect.map(wrapR2ObjectOrBody)) as any,
    delete: (keys: string | string[]) => use((raw) => raw.delete(keys)),
    createMultipartUpload: (key: string, options?: MultipartOptions) =>
      use((raw) => raw.createMultipartUpload(key, options)).pipe(Effect.map(wrapR2MultipartUpload)),
    resumeMultipartUpload: (key: string, uploadId: string) =>
      raw.pipe(
        Effect.map((raw) => raw.resumeMultipartUpload(key, uploadId)),
        Effect.map(wrapR2MultipartUpload),
      ),
  };
};

export const makeReadWriteR2Client = (
  helpers: ReturnType<typeof makeR2BucketHelpers>,
): ReadWriteBucketClient =>
  ({
    ...makeReadR2Client(helpers),
    ...makeWriteR2Client(helpers),
  }) satisfies ReadWriteBucketClient;
