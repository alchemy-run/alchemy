import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import type { HttpEffect } from "./Http.ts";
import { decodeRpcArgs, encodeRpcArgs, RpcDecodeError } from "./RpcArgs.ts";
import { bytesToBase64 } from "./Util/base64.ts";

export { decodeRpcArgs, encodeRpcArgs, RpcDecodeError };

export type Rpc<Shape> = {
  "~alchemy/rpc": Shape;
};

/**
 * Recover the user's RPC `Shape` from any of the forms a caller might pass
 * to {@link toRpcAsync}:
 *
 *   - the Worker class value's type, e.g. `typeof Backend`, which extends
 *     `Effect.Effect<Worker & Rpc<Shape>, …>`
 *   - the unwrapped `Worker & Rpc<Shape>` type
 *   - a bare `Shape` (when the caller types it explicitly)
 */
export declare namespace Rpc {
  export type Shape<W> =
    W extends Effect.Effect<infer R, any, any>
      ? R extends Rpc<infer Shape>
        ? Shape
        : R
      : W extends Rpc<infer Shape>
        ? Shape
        : W;
}

// ---------------------------------------------------------------------------
// Wire protocol shared by every transport (native Cloudflare JSRPC and the
// plain-`fetch` transport below). The marker tags travel as structured-clone
// objects over JSRPC, or as NDJSON / response headers over `fetch`.
// ---------------------------------------------------------------------------

export const StreamTag = "~alchemy/rpc/stream";
export const ErrorTag = "~alchemy/rpc/error";
export const StreamErrorTag = "~alchemy/rpc/stream-error";

export type StreamEncoding = "bytes" | "jsonl";

export type RpcStreamEnvelope = {
  _tag: typeof StreamTag;
  encoding: StreamEncoding;
  body: ReadableStream<Uint8Array>;
};

export type RpcErrorEnvelope = {
  _tag: typeof ErrorTag;
  error: unknown;
};

export type RpcStreamErrorMarker = {
  _tag: typeof StreamErrorTag;
  error: unknown;
};

export class RpcCallError extends Data.TaggedError("RpcCallError")<{
  readonly method: string;
  readonly cause: unknown;
  /** The HTTP status the transport answered with, when the failure was a response. */
  readonly status?: number | undefined;
}> {
  override get message() {
    return `RPC call to "${this.method}" failed: ${
      this.cause instanceof Error ? this.cause.message : String(this.cause)
    }`;
  }
}

export class RpcRemoteStreamError extends Data.TaggedError("RpcRemoteStreamError")<{
  readonly error: unknown;
}> {}

export const isRpcStreamErrorMarker = (value: unknown): value is RpcStreamErrorMarker =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === StreamErrorTag &&
  "error" in value;

export const isRpcErrorEnvelope = (value: unknown): value is RpcErrorEnvelope =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === ErrorTag &&
  "error" in value;

export const isRpcStreamEnvelope = (value: unknown): value is RpcStreamEnvelope =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === StreamTag &&
  "encoding" in value &&
  (value.encoding === "bytes" || value.encoding === "jsonl") &&
  "body" in value &&
  value.body instanceof ReadableStream;

/**
 * Normalize an error value into a plain, structured-clone-safe object.
 * Tagged errors keep `_tag` and all own enumerable fields.
 * Plain `Error` instances keep `name`, `message`, and `stack`.
 */
export const encodeRpcError = (error: unknown): unknown => {
  if (error === null || error === undefined) return error;
  if (typeof error !== "object") return error;

  const obj = error as Record<string, unknown>;
  if ("_tag" in obj && typeof obj._tag === "string") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = obj[key];
    }
    if (error instanceof Error && !("message" in out)) {
      out.message = (error as Error).message;
    }
    return out;
  }

  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }

  return error;
};

// ---------------------------------------------------------------------------
// Stream decoding (client side): turn a wire byte-stream into a typed Effect
// `Stream`, lifting embedded error markers into the error channel.
// ---------------------------------------------------------------------------

/**
 * Decode a wire byte stream into the original values. `bytes` streams pass
 * through untouched; `jsonl` streams are split per-line, JSON-parsed, and any
 * embedded {@link RpcStreamErrorMarker} is lifted into the error channel.
 */
export const decodeRpcByteStream = <E>(
  bytes: Stream.Stream<Uint8Array, E>,
  encoding: StreamEncoding,
): Stream.Stream<any, E | RpcDecodeError | RpcRemoteStreamError> => {
  if (encoding === "bytes") {
    return bytes;
  }
  return bytes.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.filter((line) => line.length > 0),
    Stream.mapEffect((line) =>
      Effect.try({
        try: () => JSON.parse(line),
        catch: (cause) => new RpcDecodeError({ cause }),
      }),
    ),
    Stream.flatMap((value) =>
      isRpcStreamErrorMarker(value)
        ? Stream.fail(new RpcRemoteStreamError({ error: value.error }))
        : Stream.succeed(value),
    ),
  );
};

export const fromRpcReadableStream = (
  body: ReadableStream<Uint8Array>,
  encoding: StreamEncoding,
): Stream.Stream<any, Socket.SocketError | RpcDecodeError | RpcRemoteStreamError> =>
  decodeRpcByteStream(
    Stream.fromReadableStream({
      evaluate: () => body,
      onError: (cause) =>
        Socket.isSocketError(cause)
          ? cause
          : Socket.SocketError.make({
              reason: Socket.SocketReadError.make({ cause }),
            }),
    }),
    encoding,
  );

export const fromRpcStreamEnvelope = (
  envelope: RpcStreamEnvelope,
): Stream.Stream<any, Socket.SocketError | RpcDecodeError | RpcRemoteStreamError> =>
  fromRpcReadableStream(envelope.body, envelope.encoding);

export const decodeRpcValue = (value: unknown) => {
  if (isRpcStreamEnvelope(value)) {
    return fromRpcReadableStream(value.body, value.encoding);
  }

  if (value instanceof ReadableStream) {
    return fromRpcReadableStream(value, "bytes");
  }

  return value;
};

/**
 * A tagged-error class an RPC surface can declare (e.g. a Durable Object's
 * `errors` prop) so failures crossing the RPC boundary are reconstructed as
 * real class instances instead of the plain `{ _tag, ...fields }` objects
 * {@link encodeRpcError} produces. `identifier` is the static tag that
 * `Schema.TaggedError` classes carry; other classes match by class `name`.
 */
export interface RpcErrorClass {
  new (props: never): unknown;
  readonly identifier?: string;
}

/**
 * Build a reviver from declared error classes: a failure shaped
 * `{ _tag, ...fields }` whose tag matches a declared class is
 * reconstructed via that class's constructor (both sides of the RPC import
 * the same class declaration, so the schema is shared by construction).
 * Unmatched or already-revived errors pass through untouched.
 */
export const makeRpcErrorReviver = (
  errors: ReadonlyArray<RpcErrorClass> | undefined,
): ((error: unknown) => unknown) => {
  if (errors === undefined || errors.length === 0) {
    return (error) => error;
  }
  const byTag = new Map<string, RpcErrorClass>();
  for (const cls of errors) {
    byTag.set(cls.identifier ?? cls.name, cls);
  }
  return (error) => {
    if (typeof error !== "object" || error === null || !("_tag" in error)) {
      return error;
    }
    const cls = byTag.get((error as { _tag: string })._tag);
    if (cls === undefined || error instanceof cls) {
      return error;
    }
    try {
      return new (cls as new (props: unknown) => unknown)(error);
    } catch {
      // A malformed wire object must not turn into a defect here — the
      // caller still sees the raw envelope error.
      return error;
    }
  };
};

/**
 * Wrap a finished RPC stub so every method's failure channel runs through
 * {@link makeRpcErrorReviver}: engines whose stub factory does not decode
 * with a reviver itself (fetch-RPC, an engine gateway client) get declared
 * error classes reconstructed uniformly. Without declared errors the stub
 * is returned as-is.
 */
export const reviveRpcStubErrors = <Shape>(
  stub: Shape,
  errors: ReadonlyArray<RpcErrorClass> | undefined,
): Shape => {
  if (errors === undefined || errors.length === 0) {
    return stub;
  }
  const revive = makeRpcErrorReviver(errors);
  return new Proxy(stub as object, {
    get: (target, prop) => {
      const member = Reflect.get(target, prop);
      if (typeof member !== "function") {
        return member;
      }
      return (...args: readonly unknown[]) => {
        const result = member.apply(target, args);
        return Effect.isEffect(result)
          ? asEffectOrStream(
              // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- an untyped remote stub's result; failures are revived below
              (result as Effect.Effect<unknown, unknown>).pipe(Effect.mapError(revive)),
            )
          : result;
      };
    },
  }) as Shape;
};

/**
 * Decode an RPC return value, lifting error envelopes into the Effect
 * error channel so that remote `Effect.fail(...)` values are recoverable.
 * When `revive` is given (see {@link makeRpcErrorReviver}), envelope errors
 * are reconstructed as their declared error classes.
 */
export const decodeRpcResult = (
  value: unknown,
  revive?: (error: unknown) => unknown,
): Effect.Effect<unknown, unknown> => {
  if (isRpcErrorEnvelope(value)) {
    return Effect.fail(revive === undefined ? value.error : revive(value.error));
  }
  return Effect.succeed(decodeRpcValue(value));
};

// ---------------------------------------------------------------------------
// Stream encoding (server side): turn a typed Effect `Stream` into a wire
// byte stream, embedding any failure as a trailing error marker.
// ---------------------------------------------------------------------------

const encodeStreamErrorMarker = (cause: Cause.Cause<unknown>): string => {
  const failReason = cause.reasons.find(Cause.isFailReason);
  const error = failReason ? encodeRpcError(failReason.error) : undefined;
  return (
    JSON.stringify({
      _tag: StreamErrorTag,
      error,
    } satisfies RpcStreamErrorMarker) + "\n"
  );
};

const appendStreamErrors = <R>(s: Stream.Stream<string, unknown, R>) =>
  s.pipe(Stream.catchCause((cause) => cause.pipe(encodeStreamErrorMarker, Stream.succeed)));

export const toRpcStream = (stream: Stream.Stream<any, any, any>) =>
  Effect.suspend(() => {
    // A peeled remainder is only valid while its scope is open. Transfer
    // that scope to the response body instead of closing it on return.
    const scope = Scope.makeUnsafe();
    const toBody = (body: Stream.Stream<Uint8Array, any>) =>
      body.pipe(
        Stream.onExit((exit) => Scope.close(scope, exit)),
        Stream.toReadableStream(),
      );
    return Effect.gen(function* () {
      const [head, rest] = yield* Stream.peel(stream, Sink.head()).pipe(
        Effect.provideService(Scope.Scope, scope),
      );

      if (Option.isSome(head) && head.value instanceof Uint8Array) {
        return {
          _tag: StreamTag,
          encoding: "bytes",
          body: toBody(rest.pipe(Stream.prepend([head.value]))),
        } satisfies RpcStreamEnvelope;
      }

      const body = Option.isSome(head) ? rest.pipe(Stream.prepend([head.value])) : rest;

      return {
        _tag: StreamTag,
        encoding: "jsonl",
        body: toBody(
          body.pipe(
            Stream.map((value) => JSON.stringify(value) + "\n"),
            appendStreamErrors,
            Stream.encodeText,
          ),
        ),
      } satisfies RpcStreamEnvelope;
    }).pipe(
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  }).pipe(
    Effect.catchCause((cause) => {
      const failReason = cause.reasons.find(Cause.isFailReason);
      if (failReason) {
        return Effect.succeed({
          _tag: StreamTag,
          encoding: "jsonl",
          body: cause.pipe(
            encodeStreamErrorMarker,
            Stream.succeed,
            Stream.encodeText,
            Stream.toReadableStream(),
          ),
        } satisfies RpcStreamEnvelope);
      }
      return cause.pipe(Cause.squash, Effect.die);
    }),
  );

// ---------------------------------------------------------------------------
// `fetch`-transport stream codec. Unlike the JSRPC path above (which can peel
// to pick a raw-`bytes` vs `jsonl` encoding because its `ReadableStream` body
// is materialized eagerly), an HTTP response body is consumed lazily AFTER the
// handler returns — so peeling here would tie the source to the handler scope
// and truncate the body to its first element once that scope closes. Instead
// this codec is uniformly NDJSON and FULLY LAZY (no peel, no scope): each line
// is a JSON value, `Uint8Array` chunks are tagged + base64-encoded so binary
// streams round-trip, and a failure is appended as a trailing error marker.
// ---------------------------------------------------------------------------

/** Response header flag marking an NDJSON streamed body (vs a JSON value). */
export const RPC_STREAM_HEADER = "x-alchemy-rpc-stream";

const BytesTag = "~alchemy/rpc/bytes";

type RpcBytesChunk = { _tag: typeof BytesTag; b64: string };

const isRpcBytesChunk = (value: unknown): value is RpcBytesChunk =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === BytesTag &&
  "b64" in value;

const fromBase64 = (b64: string): Uint8Array => {
  const decode = (
    Uint8Array as Uint8ArrayConstructor & { fromBase64?: (value: string) => Uint8Array }
  ).fromBase64;
  if (typeof b64 === "string" && typeof decode === "function") {
    try {
      return decode.call(Uint8Array, b64);
    } catch {
      // Preserve atob's InvalidCharacterError and coercion semantics for bad
      // wire values; fromBase64 uses SyntaxError instead. Valid input stays
      // on the native path without an intermediate binary string.
    }
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
};

/**
 * JSON that keeps bytes: a `Uint8Array` anywhere in `value` is tagged and
 * base64-encoded, and {@link decodeRpcJson} gives it back. A call's
 * arguments and its result go through it.
 */
export const encodeRpcJson = (value: unknown): string =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    // The holder's own value: a Node `Buffer` reaches `item` already turned
    // into an array of numbers by its `toJSON`.
    const raw = this[key];
    return raw instanceof Uint8Array
      ? ({ _tag: BytesTag, b64: bytesToBase64(raw) } satisfies RpcBytesChunk)
      : item;
  }) ?? "null";

/** Decode {@link encodeRpcJson}'s text. An empty text is `undefined`. */
export const decodeRpcJson = (text: string): unknown =>
  text === ""
    ? undefined
    : JSON.parse(text, (_key, item) => (isRpcBytesChunk(item) ? fromBase64(item.b64) : item));

/**
 * Encode a `Stream` as a lazy NDJSON byte stream for an HTTP response body.
 * No peeking, so nothing is held open across the handler→body-streaming
 * boundary. `Uint8Array` elements are tagged + base64-encoded; a source
 * failure is appended as a trailing {@link RpcStreamErrorMarker}.
 */
export const encodeRpcResponseStream = (
  stream: Stream.Stream<any, any, any>,
): Stream.Stream<Uint8Array, never, any> =>
  appendStreamErrors(
    stream.pipe(
      Stream.map((value) =>
        value instanceof Uint8Array
          ? JSON.stringify({ _tag: BytesTag, b64: bytesToBase64(value) }) + "\n"
          : JSON.stringify(value) + "\n",
      ),
    ),
  ).pipe(Stream.encodeText);

/**
 * Decode an NDJSON byte stream produced by {@link encodeRpcResponseStream}:
 * tagged byte chunks become `Uint8Array`, a {@link RpcStreamErrorMarker} is
 * lifted into the error channel, everything else is the decoded JSON value.
 */
export const decodeRpcResponseStream = <E>(
  bytes: Stream.Stream<Uint8Array, E>,
): Stream.Stream<any, E | RpcDecodeError | RpcRemoteStreamError> =>
  decodeRpcLines(bytes.pipe(Stream.decodeText, Stream.splitLines));

const decodeRpcLines = <E>(
  lines: Stream.Stream<string, E>,
): Stream.Stream<any, E | RpcDecodeError | RpcRemoteStreamError> =>
  lines.pipe(
    Stream.filter((line) => line.length > 0),
    Stream.mapEffect((line) =>
      Effect.try({
        try: () => JSON.parse(line),
        catch: (cause) => new RpcDecodeError({ cause }),
      }),
    ),
    Stream.flatMap((value) =>
      isRpcStreamErrorMarker(value)
        ? Stream.fail(new RpcRemoteStreamError({ error: value.error }))
        : Stream.succeed(isRpcBytesChunk(value) ? fromBase64(value.b64) : value),
    ),
  );

// ---------------------------------------------------------------------------
// A value with one `Stream` in it: an upload's body among a call's arguments
// (`put({ Key, Body })`), a download's body in its result. The value goes
// first, as one line of JSON with the stream left out; the stream's chunks
// follow as they are produced. A header names where the stream belongs.
// ---------------------------------------------------------------------------

/** Names the member of a call's arguments, or of its result, streamed after it. */
export const RPC_STREAM_MEMBER_HEADER = "x-alchemy-rpc-stream-member";

/** A member of a value, or a member of one of its members. */
type MemberPath = readonly [string] | readonly [string, string];

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype || proto === null;
};

// A forwarded RPC call is an Effect and a Stream at once (see
// `asEffectOrStream`): it is a value to run, not a stream to send.
const isStreamOnly = (value: unknown) => Stream.isStream(value) && !Effect.isEffect(value);

/** Where the one `Stream` in `value` is: a member of it, or of one of its members. */
const streamMemberOf = (value: unknown): MemberPath | undefined => {
  if (!isPlain(value)) return undefined;
  const keys = Object.keys(value);
  for (const key of keys) {
    if (isStreamOnly(value[key])) return [key];
  }
  for (const key of keys) {
    const member = value[key];
    if (!isPlain(member)) continue;
    for (const inner of Object.keys(member)) {
      if (isStreamOnly(member[inner])) return [key, inner];
    }
  }
  return undefined;
};

const withKey = (holder: unknown, key: string, member: unknown): unknown =>
  Array.isArray(holder)
    ? holder.map((item, index) => (String(index) === key ? member : item))
    : { ...(holder as object), [key]: member };

/** `value` with the member at `path` replaced. */
const withMember = (value: unknown, [key, inner]: MemberPath, member: unknown): unknown =>
  inner === undefined
    ? withKey(value, key, member)
    : withKey(value, key, withKey((value as Record<string, unknown>)[key], inner, member));

const memberAt = (value: unknown, [key, inner]: MemberPath): unknown => {
  const member = (value as Record<string, unknown>)[key];
  return inner === undefined ? member : (member as Record<string, unknown>)[inner];
};

// Percent-encoded, so a member named in any script is a valid header value.
const encodeMemberPath = (path: MemberPath) => encodeURIComponent(JSON.stringify(path));

const decodeMemberPath = (header: string): Effect.Effect<MemberPath, RpcDecodeError> =>
  Effect.try({
    try: () => JSON.parse(decodeURIComponent(header)) as unknown,
    catch: (cause) => new RpcDecodeError({ cause }),
  }).pipe(
    Effect.flatMap((path) =>
      Array.isArray(path) &&
      (path.length === 1 || path.length === 2) &&
      path.every((key) => typeof key === "string")
        ? Effect.succeed(path as unknown as MemberPath)
        : Effect.fail(new RpcDecodeError({ cause: `not a stream member: ${header}` })),
    ),
  );

/** `head` (one line of JSON) and then `member`'s chunks, as NDJSON. */
const encodeStreamMember = (head: string, member: unknown): Stream.Stream<Uint8Array, never, any> =>
  Stream.concat(
    Stream.encodeText(Stream.succeed(`${head}\n`)),
    encodeRpcResponseStream(member as Stream.Stream<unknown, unknown, unknown>),
  );

/**
 * The inverse of {@link encodeStreamMember}: the head's text, and the
 * member's stream. The source stays open until that stream ends, so the
 * member is read as its consumer pulls it.
 */
const decodeStreamMember = <E>(
  bytes: Stream.Stream<Uint8Array, E>,
): Effect.Effect<
  readonly [head: string, member: Stream.Stream<any, E | RpcDecodeError | RpcRemoteStreamError>],
  E
> =>
  Effect.suspend(() => {
    const scope = Scope.makeUnsafe();
    return bytes.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.peel(Sink.head()),
      Effect.provideService(Scope.Scope, scope),
      Effect.map(
        ([head, rest]) =>
          [
            Option.getOrElse(head, () => ""),
            decodeRpcLines(rest).pipe(Stream.onExit((exit) => Scope.close(scope, exit))),
          ] as const,
      ),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });

/**
 * A call's arguments as a request body. A `Stream` among them is sent after
 * the others, as it is produced.
 */
export const rpcRequestBody =
  (args: ReadonlyArray<unknown>) =>
  (request: HttpClientRequest.HttpClientRequest): HttpClientRequest.HttpClientRequest => {
    const member = streamMemberOf(args);
    if (member === undefined) {
      return HttpClientRequest.bodyText(
        request,
        encodeRpcArgs(args, encodeRpcJson),
        "application/json",
      );
    }
    const head = encodeRpcArgs(withMember(args, member, null) as unknown[], encodeRpcJson);
    return request.pipe(
      HttpClientRequest.setHeader(RPC_STREAM_MEMBER_HEADER, encodeMemberPath(member)),
      HttpClientRequest.bodyStream(
        // The member's own services were provided where the call was made.
        encodeStreamMember(head, memberAt(args, member)) as Stream.Stream<Uint8Array>,
        { contentType: "application/x-ndjson" },
      ),
    );
  };

/** The arguments of the call a request carries: the inverse of {@link rpcRequestBody}. */
export const decodeRpcRequest = <E>(request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly text: Effect.Effect<string, E>;
  readonly stream: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<Array<unknown>, E | RpcDecodeError> => {
  const header = request.headers[RPC_STREAM_MEMBER_HEADER];
  if (header === undefined) {
    return Effect.flatMap(request.text, (text) => decodeRpcArgs(text, decodeRpcJson));
  }
  return Effect.gen(function* () {
    const path = yield* decodeMemberPath(header);
    const [head, member] = yield* decodeStreamMember(request.stream);
    const args = yield* decodeRpcArgs(head, decodeRpcJson);
    return withMember(args, path, member) as Array<unknown>;
  });
};

const JSON_RESPONSE = { contentType: "application/json" } as const;

/**
 * A result as a response: a JSON value, a stream (flagged with
 * {@link RPC_STREAM_HEADER}), or a value with one member streamed after it
 * (flagged with {@link RPC_STREAM_MEMBER_HEADER}).
 *
 * A stream body is fully lazy: nothing is held open between the handler
 * returning and the body being read. Its services are the method's own,
 * which the surrounding runtime provides.
 */
const rpcResponse = (result: unknown): HttpServerResponse.HttpServerResponse => {
  if (Stream.isStream(result)) {
    return HttpServerResponse.stream(encodeRpcResponseStream(result) as Stream.Stream<Uint8Array>, {
      headers: { [RPC_STREAM_HEADER]: "ndjson" },
    });
  }
  const member = streamMemberOf(result);
  if (member === undefined) {
    return HttpServerResponse.text(encodeRpcJson(result ?? null), JSON_RESPONSE);
  }
  return HttpServerResponse.stream(
    encodeStreamMember(
      encodeRpcJson(withMember(result, member, null)),
      memberAt(result, member),
    ) as Stream.Stream<Uint8Array>,
    {
      headers: { [RPC_STREAM_MEMBER_HEADER]: encodeMemberPath(member) },
      contentType: "application/x-ndjson",
    },
  );
};

/**
 * Answer a call with what its method returned: run it if it is an Effect,
 * and encode its result, or its typed failure as an error envelope for
 * {@link decodeRpcResult} to fail with. A defect is left to the caller.
 */
export const answerRpc = (
  invoked: unknown,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  // A *genuine* `Stream` (not an Effect) is encoded directly. A nested-RPC
  // value built by {@link asEffectOrStream} is BOTH an Effect and a Stream —
  // it MUST be run as an effect (below), otherwise a forwarded value method
  // (e.g. a DO method returning `container.readObject(key)`) would be
  // mis-served as a stream envelope and decoded by the caller as a `Stream`
  // instead of the value.
  if (isStreamOnly(invoked)) return Effect.sync(() => rpcResponse(invoked));
  // The resolved value may itself be a `Stream` (a forwarded nested
  // *streaming* RPC), or hold one: {@link rpcResponse} encodes each.
  return Effect.match(
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- a method's result, whose services the surrounding runtime provides
    (Effect.isEffect(invoked) ? invoked : Effect.succeed(invoked)) as Effect.Effect<
      unknown,
      unknown
    >,
    {
      onSuccess: rpcResponse,
      onFailure: (error) =>
        HttpServerResponse.text(
          encodeRpcJson({
            _tag: ErrorTag,
            error: encodeRpcError(error),
          } satisfies RpcErrorEnvelope),
          JSON_RESPONSE,
        ),
    },
  );
};

/**
 * What a response carries, as {@link answerRpc} wrote it. A typed failure
 * is still its envelope: pass the value to {@link decodeRpcResult}.
 */
export const decodeRpcResponse = <E>(response: {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly text: Effect.Effect<string, E>;
  readonly stream: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<unknown, E | RpcDecodeError> => {
  if (response.headers[RPC_STREAM_HEADER] !== undefined) {
    return Effect.succeed(response.stream.pipe(decodeRpcResponseStream));
  }
  const decode = (text: string) =>
    Effect.try({
      try: () => decodeRpcJson(text),
      catch: (cause) => new RpcDecodeError({ cause }),
    });
  const header = response.headers[RPC_STREAM_MEMBER_HEADER];
  if (header === undefined) return Effect.flatMap(response.text, decode);
  return Effect.gen(function* () {
    const path = yield* decodeMemberPath(header);
    const [head, member] = yield* decodeStreamMember(response.stream);
    return withMember(yield* decode(head), path, member);
  });
};

// ---------------------------------------------------------------------------
// `asEffectOrStream`: a single value usable as BOTH an `Effect` and a `Stream`.
// ---------------------------------------------------------------------------

// Effect's internal Stream brand. `Stream.isStream` recognises a value by
// this property and reads its `channel`. An RPC stub method can't know
// synchronously whether the remote method returns a value or a `Stream`
// (the call is async), yet its declared type mirrors the remote `Shape`
// verbatim — value methods are typed `Effect<A>`, streaming methods `Stream<A>`.
// We satisfy BOTH by handing back the call `Effect` augmented with the Stream
// brand + channel, so the single return value can be `yield*`-ed / `.pipe`d as
// an Effect (value methods, e.g. `stub.put(k, v).pipe(Effect.orDie)`) AND piped
// through `Stream.*` combinators (streaming methods, e.g.
// `stub.tick(n).pipe(Stream.map(...))`).
const StreamTypeId = "~effect/Stream";

export const asEffectOrStream = (
  call: Effect.Effect<unknown, unknown>,
): Effect.Effect<unknown, unknown> => {
  const streamForm = Stream.unwrap(
    Effect.map(call, (value) => (Stream.isStream(value) ? value : Stream.succeed(value))),
  );
  return Object.assign(call, {
    [StreamTypeId]: (streamForm as any)[StreamTypeId],
    channel: (streamForm as any).channel,
  });
};

// ---------------------------------------------------------------------------
// `fetch` transport: a transport-agnostic RPC over plain HTTP. Each method is
// a `POST {RPC_PATH_PREFIX}{name}` whose request body is the JSON-encoded
// argument array; the response is either a JSON value, a JSON error envelope,
// or a streamed body (NDJSON / raw bytes) flagged by response headers.
// ---------------------------------------------------------------------------

/** Path prefix under which RPC methods are dispatched. */
export const RPC_PATH_PREFIX = "/__rpc__/";

/**
 * The RPC method a request addresses, or `undefined` when the request is
 * not an RPC call. Matches the {@link RPC_PATH_PREFIX} on the URL's
 * *pathname* only — a query string or fragment containing the prefix is
 * not a dispatch.
 */
export const rpcMethodOf = (request: { readonly url: string }): string | undefined => {
  // String scanning, not `new URL`: this runs on every RPC request.
  const { url } = request;
  let end = url.length;
  for (const delimiter of ["?", "#"]) {
    const at = url.indexOf(delimiter);
    if (at !== -1 && at < end) end = at;
  }
  const prefixAt = url.indexOf(RPC_PATH_PREFIX);
  if (prefixAt === -1 || prefixAt + RPC_PATH_PREFIX.length > end) {
    return undefined;
  }
  return decodeURIComponent(url.slice(prefixAt + RPC_PATH_PREFIX.length, end));
};

/**
 * Build a typed RPC stub over a plain `fetch` transport. Any property that
 * isn't an own property of `base` is treated as a remote method: calling it
 * `POST`s `{baseUrl}{RPC_PATH_PREFIX}{name}` with the JSON-encoded arguments
 * and decodes the response into an {@link asEffectOrStream} value (so value
 * methods `yield*` as `Effect`s and streaming methods pipe as `Stream`s).
 */
export const makeFetchRpcStub = <Shape>(options: {
  readonly fetch: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, unknown>;
  readonly baseUrl?: string;
  /** Own properties that take precedence over remote-method dispatch. */
  readonly base?: Record<string, unknown>;
}): Shape => {
  const baseUrl = options.baseUrl ?? "http://alchemy-rpc";
  const target: Record<string, unknown> = options.base ?? {};

  return new Proxy(target, {
    get: (obj, prop) => {
      if (prop in obj) return obj[prop as keyof typeof obj];
      if (typeof prop !== "string") return undefined;
      return (...args: unknown[]) =>
        asEffectOrStream(
          Effect.gen(function* () {
            const request = HttpClientRequest.post(
              `${baseUrl}${RPC_PATH_PREFIX}${encodeURIComponent(prop)}`,
            ).pipe(rpcRequestBody(args));
            const response = yield* options
              .fetch(request)
              .pipe(Effect.mapError((cause) => new RpcCallError({ method: prop, cause })));

            if (response.status < 200 || response.status >= 300) {
              return yield* new RpcCallError({
                method: prop,
                cause: `HTTP ${response.status}`,
                status: response.status,
              });
            }

            const value = yield* decodeRpcResponse(response).pipe(
              Effect.mapError((cause) => new RpcCallError({ method: prop, cause })),
            );
            return yield* decodeRpcResult(value);
          }),
        );
    },
  }) as Shape;
};

/**
 * Serve the RPC methods on `shape` over the {@link RPC_PATH_PREFIX} route,
 * delegating every other request to `fallback`. The mirror of {@link
 * makeFetchRpcStub}: method arguments are read from the JSON request body, the
 * method is invoked, and the result is encoded as a JSON value, a JSON error
 * envelope, or a streamed body (flagged via {@link RPC_STREAM_HEADER}).
 */
export const serveRpc = <Req = never>(
  shape: Record<string, unknown>,
  fallback: HttpEffect<Req>,
): HttpEffect<Req> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const name = rpcMethodOf(request);
    if (name === undefined) {
      return yield* fallback;
    }

    // A name like `constructor`, `toString` or `__proto__` must not reach
    // `Object.prototype`.
    const method = name in Object.prototype ? undefined : shape[name];
    if (typeof method !== "function") {
      return HttpServerResponse.text(`Unknown RPC method "${name}"`, {
        status: 404,
      });
    }

    // Keep arg-decode failures out of the handler's error channel — a
    // malformed argument payload is a client error, so answer 400.
    const args = yield* decodeRpcRequest(request).pipe(
      Effect.catchTag("RpcDecodeError", (error) => Effect.succeed(error)),
    );
    if (!Array.isArray(args)) {
      return HttpServerResponse.text(`Invalid RPC arguments for "${name}": ${args.message}`, {
        status: 400,
      });
    }

    return yield* answerRpc((method as (...a: unknown[]) => unknown)(...args));
  });
