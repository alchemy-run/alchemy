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
import { reportCause } from "./HttpEffect.ts";
import {
  decodeRpcArgs,
  decodeRpcAnswer,
  encodeRpcArgs,
  encodeRpcAnswer,
  RpcDecodeError,
} from "./RpcArgs.ts";
import { bytesToBase64 } from "./Util/base64.ts";

export { decodeRpcArgs, decodeRpcAnswer, encodeRpcArgs, encodeRpcAnswer, RpcDecodeError };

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
  /** Absent from the markers older servers wrote for a defect or interrupt. */
  error?: unknown;
};

const DefectTag = "~alchemy/rpc/defect";

/**
 * A call or stream that died after its response began. A gateway call's
 * carries its cause as text. A streamed method's, which arrives as the
 * `error` of an {@link RpcRemoteStreamError}, only says that the stream died
 * or was interrupted: the server reports the cause and never sends it.
 */
export interface RpcDefect {
  readonly _tag: typeof DefectTag;
  readonly message: string;
}

export const isRpcDefect = (value: unknown): value is RpcDefect =>
  typeof value === "object" && value !== null && "_tag" in value && value._tag === DefectTag;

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

// No `"error" in value` check: older servers wrote a defect or
// interrupt as `{ "_tag": StreamErrorTag }` with no `error` key, and that line
// must still fail the stream rather than arrive as an ordinary element.
export const isRpcStreamErrorMarker = (value: unknown): value is RpcStreamErrorMarker =>
  typeof value === "object" && value !== null && "_tag" in value && value._tag === StreamErrorTag;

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

const streamErrorMarker = (error: unknown): string =>
  JSON.stringify({ _tag: StreamErrorTag, error } satisfies RpcStreamErrorMarker) + "\n";

/**
 * The marker a stream that stopped with `cause` ends with. A typed failure
 * crosses as its encoded error. A defect or an interrupt crosses as an
 * {@link RpcDefect} that only says so: its cause can hold sensitive data, so,
 * like an HTTP handler's, it is reported on the server and never sent.
 */
const encodeStreamErrorMarker = (cause: Cause.Cause<unknown>): Effect.Effect<string> =>
  cause.pipe(
    Cause.findErrorOption,
    Option.match({
      onSome: (error) => Effect.succeed(streamErrorMarker(encodeRpcError(error))),
      onNone: () =>
        reportCause(cause, "RPC stream died").pipe(
          Effect.as(
            streamErrorMarker({
              _tag: DefectTag,
              message: Cause.hasInterruptsOnly(cause)
                ? "the remote stream was interrupted"
                : "the remote stream died",
            } satisfies RpcDefect),
          ),
        ),
    }),
  );

const appendStreamErrors = <R>(s: Stream.Stream<string, unknown, R>) =>
  s.pipe(Stream.catchCause((cause) => cause.pipe(encodeStreamErrorMarker, Stream.fromEffect)));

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
            Stream.fromEffect,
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

// A forwarded RPC call is an Effect and a Stream at once (see
// `asEffectOrStream`): it is a value to run, not a stream to send.
const isStreamOnly = (value: unknown) => Stream.isStream(value) && !Effect.isEffect(value);

const StreamMemberTag = "~alchemy/rpc/stream-member";

const isRpcStreamMarker = (value: unknown) =>
  typeof value === "object" && value !== null && "_tag" in value && value._tag === StreamMemberTag;

/**
 * JSON that keeps bytes: a `Uint8Array` anywhere in `value` is tagged and
 * base64-encoded, and {@link decodeRpcJson} gives it back. A call's
 * arguments and its result go through it.
 *
 * A `Stream` that `take` accepts is left out, with a marker in its place:
 * it is sent after the value (see {@link RPC_STREAM_MEMBER_HEADER}).
 */
export const encodeRpcJson = (value: unknown, take?: (stream: unknown) => boolean): string =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    // The holder's own value: a Node `Buffer` reaches `item` already turned
    // into an array of numbers by its `toJSON`.
    const raw = this[key];
    if (raw instanceof Uint8Array) {
      return { _tag: BytesTag, b64: bytesToBase64(raw) } satisfies RpcBytesChunk;
    }
    return take !== undefined && isStreamOnly(raw) && take(raw) ? { _tag: StreamMemberTag } : item;
  }) ?? "null";

/**
 * Decode {@link encodeRpcJson}'s text. An empty text is `undefined`.
 * `stream` goes where the text marks one.
 */
export const decodeRpcJson = (text: string, stream?: unknown): unknown =>
  text === ""
    ? undefined
    : JSON.parse(text, (_key, item) =>
        isRpcBytesChunk(item)
          ? fromBase64(item.b64)
          : stream !== undefined && isRpcStreamMarker(item)
            ? stream
            : item,
      );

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
// first, as one line of JSON with a marker where the stream was; the stream's
// chunks follow as they are produced.
// ---------------------------------------------------------------------------

/** Flags a body that is a value's line, then the chunks of the `Stream` in it. */
export const RPC_STREAM_MEMBER_HEADER = "x-alchemy-rpc-stream-member";

/**
 * What `encode` wrote, and the one `Stream` it left out: `encode` passes
 * `take` to {@link encodeRpcJson}, which marks the first stream it meets.
 */
const withoutStream = (encode: (take: (stream: unknown) => boolean) => string) => {
  let taken: unknown;
  const head = encode((stream) => (taken ??= stream) === stream);
  return [head, taken] as const;
};

/** `head` (one line of JSON) and then `stream`'s chunks, as NDJSON. */
const encodeStreamMember = (head: string, stream: unknown): Stream.Stream<Uint8Array, never, any> =>
  Stream.succeed(`${head}\n`).pipe(
    Stream.encodeText,
    Stream.concat(encodeRpcResponseStream(stream as Stream.Stream<unknown, unknown, unknown>)),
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
    const [head, stream] = withoutStream((take) =>
      encodeRpcArgs(args, (value) => encodeRpcJson(value, take)),
    );
    return stream === undefined
      ? HttpClientRequest.bodyText(request, head, "application/json")
      : request.pipe(
          HttpClientRequest.setHeader(RPC_STREAM_MEMBER_HEADER, "ndjson"),
          HttpClientRequest.bodyStream(
            // The stream's own services were provided where the call was made.
            encodeStreamMember(head, stream) as Stream.Stream<Uint8Array>,
            { contentType: "application/x-ndjson" },
          ),
        );
  };

/** The arguments of the call a request carries: the inverse of {@link rpcRequestBody}. */
export const decodeRpcRequest = <E>(request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly text: Effect.Effect<string, E>;
  readonly stream: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<Array<unknown>, E | RpcDecodeError> =>
  request.headers[RPC_STREAM_MEMBER_HEADER] === undefined
    ? Effect.flatMap(request.text, (text) => decodeRpcArgs(text, decodeRpcJson))
    : request.stream.pipe(
        decodeStreamMember,
        Effect.flatMap(([head, stream]) =>
          decodeRpcArgs(head, (text) => decodeRpcJson(text, stream)),
        ),
      );

const JSON_RESPONSE = { contentType: "application/json" } as const;

/**
 * A result as a response: a JSON value, a stream (flagged with
 * {@link RPC_STREAM_HEADER}), or a value with one member streamed after it
 * (flagged with {@link RPC_STREAM_MEMBER_HEADER}). `undefined` is an empty
 * body, which {@link decodeRpcJson} reads back.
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
  if (result === undefined) return HttpServerResponse.text("", JSON_RESPONSE);
  const [head, stream] = withoutStream((take) => encodeRpcJson(result, take));
  return stream === undefined
    ? HttpServerResponse.text(head, JSON_RESPONSE)
    : HttpServerResponse.stream(encodeStreamMember(head, stream) as Stream.Stream<Uint8Array>, {
        headers: { [RPC_STREAM_MEMBER_HEADER]: "ndjson" },
        contentType: "application/x-ndjson",
      });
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
  const decode = (text: string, stream?: unknown) =>
    Effect.try({
      try: () => decodeRpcJson(text, stream),
      catch: (cause) => new RpcDecodeError({ cause }),
    });
  if (response.headers[RPC_STREAM_MEMBER_HEADER] === undefined) {
    return Effect.flatMap(response.text, (text) => decode(text));
  }
  return response.stream.pipe(
    decodeStreamMember,
    Effect.flatMap(([head, stream]) => decode(head, stream)),
  );
};

// ---------------------------------------------------------------------------
// Frames: how a sandbox gateway's calls and results travel. A body is a run of
// frames, each a kind byte, a 4-byte length and its payload, so bytes cross
// as bytes, never as base64. The first frame is the value as JSON, with a
// marker where each `Uint8Array` was and where its one `Stream` was. A frame
// of bytes follows for each marked `Uint8Array`, in order, and then the
// stream's elements, one frame each, as they are produced: a chunk of bytes
// as bytes, any other value as JSON, a failure as a trailing error marker.
// ---------------------------------------------------------------------------

const JSON_FRAME = 0;
const BYTES_FRAME = 1;
/** An empty frame a response opens with, so it is sent before its call runs. */
const OPEN_FRAME = 2;

const FRAMES = { contentType: "application/x-alchemy-rpc-frames" } as const;

const BytesRefTag = "~alchemy/rpc/bytes-ref";
/** A marked `Uint8Array` as the head's JSON writes it, which no string can contain. */
const BYTES_REF = JSON.stringify({ _tag: BytesRefTag });

const isBytesRef = (value: unknown) =>
  typeof value === "object" && value !== null && "_tag" in value && value._tag === BytesRefTag;

const frameHeader = (kind: number, length: number) => {
  const header = new Uint8Array(5);
  header[0] = kind;
  new DataView(header.buffer).setUint32(1, length);
  return header;
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const jsonFrame = (text: string): ReadonlyArray<Uint8Array> => {
  const payload = textEncoder.encode(text);
  return [frameHeader(JSON_FRAME, payload.length), payload];
};

// The bytes are sent as they are, after their header: never copied.
const bytesFrame = (bytes: Uint8Array): ReadonlyArray<Uint8Array> => [
  frameHeader(BYTES_FRAME, bytes.length),
  bytes,
];

/** `value`'s head (its JSON with markers), the bytes it marked, and its one `Stream`. */
const splitValue = (value: unknown) => {
  const bytes: Array<Uint8Array> = [];
  let member: unknown;
  const head =
    JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
      // The holder's own value: a Node `Buffer` reaches `item` already turned
      // into an array of numbers by its `toJSON`.
      const raw = this[key];
      if (raw instanceof Uint8Array) {
        bytes.push(raw);
        return { _tag: BytesRefTag };
      }
      return isStreamOnly(raw) && (member ??= raw) === raw ? { _tag: StreamMemberTag } : item;
    }) ?? "null";
  return { head, bytes, member };
};

/** A value split by {@link splitValue}, as frames. */
const encodeFrames = ({
  head,
  bytes,
  member,
}: ReturnType<typeof splitValue>): Stream.Stream<Uint8Array> => {
  const value = Stream.fromIterable([...jsonFrame(head), ...bytes.flatMap(bytesFrame)]);
  if (member === undefined) return value;
  const elements = (member as Stream.Stream<unknown, unknown>).pipe(
    Stream.map((element) =>
      element instanceof Uint8Array ? bytesFrame(element) : jsonFrame(encodeRpcJson(element)),
    ),
    Stream.catchCause((cause) =>
      cause.pipe(encodeStreamErrorMarker, Effect.map(jsonFrame), Stream.fromEffect),
    ),
    Stream.flattenIterable,
  );
  return Stream.concat(value, elements);
};

interface Frame {
  readonly kind: number;
  readonly payload: Uint8Array;
}

/** The frames in a body, however its chunks split them. */
const readFrames = <E>(
  body: Stream.Stream<Uint8Array, E>,
): Stream.Stream<Frame, E | RpcDecodeError> =>
  Stream.suspend(() => {
    let chunks: Array<Uint8Array> = [];
    let buffered = 0;
    let header: { readonly kind: number; readonly length: number } | undefined;
    // The next `length` bytes, copied only when they span chunks.
    const take = (length: number) => {
      if (length === 0) return new Uint8Array(0);
      buffered -= length;
      const first = chunks[0]!;
      if (first.length >= length) {
        if (first.length === length) chunks.shift();
        else chunks[0] = first.subarray(length);
        return first.subarray(0, length);
      }
      const out = new Uint8Array(length);
      for (let offset = 0; offset < length;) {
        const chunk = chunks[0]!;
        const n = Math.min(chunk.length, length - offset);
        out.set(chunk.subarray(0, n), offset);
        offset += n;
        if (n === chunk.length) chunks.shift();
        else chunks[0] = chunk.subarray(n);
      }
      return out;
    };
    const frames = (chunk: Uint8Array) => {
      chunks.push(chunk);
      buffered += chunk.length;
      const out: Array<Frame> = [];
      for (;;) {
        if (header === undefined) {
          if (buffered < 5) return out;
          const bytes = take(5);
          header = {
            kind: bytes[0]!,
            length: new DataView(bytes.buffer, bytes.byteOffset, 5).getUint32(1),
          };
        }
        if (buffered < header.length) return out;
        const payload = take(header.length);
        if (header.kind !== OPEN_FRAME) out.push({ kind: header.kind, payload });
        header = undefined;
      }
    };
    return body.pipe(
      Stream.map(frames),
      Stream.flattenIterable,
      Stream.concat(
        Stream.suspend(() =>
          header === undefined && buffered === 0
            ? Stream.empty
            : Stream.fail(new RpcDecodeError({ cause: "the body ended inside a frame" })),
        ),
      ),
    );
  });

/** A stream's element from its frame, or its failure from a trailing marker. */
const decodeElement = (frame: Frame) => {
  if (frame.kind === BYTES_FRAME) return Stream.succeed(frame.payload);
  const value = JSON.parse(textDecoder.decode(frame.payload), (_key, item) =>
    isRpcBytesChunk(item) ? fromBase64(item.b64) : item,
  );
  return isRpcStreamErrorMarker(value)
    ? Stream.fail(new RpcRemoteStreamError({ error: value.error }))
    : Stream.succeed(value);
};

/**
 * The inverse of {@link encodeFrames}: `revive` gets the head's text, the
 * bytes it marked, and its member's stream. The body stays open until that
 * stream ends, so the member is read as its consumer pulls it.
 */
const decodeFrames = <E, A>(
  body: Stream.Stream<Uint8Array, E>,
  revive: (
    head: string,
    bytes: ReadonlyArray<Uint8Array>,
    member: Stream.Stream<any, E | RpcDecodeError | RpcRemoteStreamError>,
  ) => Effect.Effect<A, RpcDecodeError>,
): Effect.Effect<A, E | RpcDecodeError> =>
  Effect.suspend(() => {
    const scope = Scope.makeUnsafe();
    return readFrames(body).pipe(
      // The head, then as many frames of bytes as it marked.
      Stream.peel(
        Sink.fold(
          () => ({
            head: undefined as string | undefined,
            refs: 0,
            bytes: [] as Array<Uint8Array>,
          }),
          (state) => state.head === undefined || state.bytes.length < state.refs,
          (state, frame: Frame) =>
            Effect.sync(() => {
              if (state.head !== undefined) {
                state.bytes.push(frame.payload);
                return state;
              }
              const head = textDecoder.decode(frame.payload);
              return { head, refs: head.split(BYTES_REF).length - 1, bytes: [] };
            }),
        ),
      ),
      Effect.provideService(Scope.Scope, scope),
      Effect.flatMap(([state, rest]) =>
        revive(
          state.head ?? "",
          state.bytes,
          rest.pipe(
            Stream.flatMap(decodeElement),
            Stream.onExit((exit) => Scope.close(scope, exit)),
          ),
        ),
      ),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });

/** Parse a head, putting back the bytes it marked (in order) and its member. */
const reviveHead = (head: string, bytes: ReadonlyArray<Uint8Array>, member: unknown): unknown => {
  if (head === "") return undefined;
  let next = 0;
  return JSON.parse(head, (_key, item) =>
    isBytesRef(item)
      ? bytes[next++]
      : isRpcBytesChunk(item)
        ? fromBase64(item.b64)
        : isRpcStreamMarker(item)
          ? member
          : item,
  );
};

/** A gateway call's arguments as a request body, in frames. */
export const framedRequestBody =
  (args: ReadonlyArray<unknown>) =>
  (request: HttpClientRequest.HttpClientRequest): HttpClientRequest.HttpClientRequest => {
    let split: ReturnType<typeof splitValue> | undefined;
    encodeRpcArgs(args, (value) => (split = splitValue(value)).head);
    // The stream's own services were provided where the call was made.
    return HttpClientRequest.bodyStream(request, encodeFrames(split!), FRAMES);
  };

/** The arguments a {@link framedRequestBody} carries. */
export const decodeFramedRequest = <E>(request: {
  readonly stream: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<Array<unknown>, E | RpcDecodeError> =>
  decodeFrames(request.stream, (head, bytes, member) =>
    decodeRpcArgs(head, (text) => reviveHead(text, bytes, member)),
  );

/**
 * {@link answerRpc}, in frames: `call` (reading the request's arguments,
 * calling the method) and its result, or its typed failure as an error
 * envelope, or a defect as an {@link RpcDefect}.
 *
 * With `early`, the response opens before `call` runs, and `call` runs as
 * its body is read. A proxy that holds a large request body until the answer
 * begins (Fly's holds what passes 10 MB) then passes the rest on at once. A
 * proxy that stops passing a request body once the answer begins (an AWS
 * load balancer) needs the answer after the call instead.
 */
export const answerFramed = (
  call: Effect.Effect<unknown, unknown, any>,
  options?: { readonly early?: boolean },
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  // The call's services are provided where it is answered.
  const frames = (call as Effect.Effect<unknown, unknown>).pipe(
    // A method's result is run when it is an Effect (a forwarded call is an
    // Effect and a Stream at once), and sent as it is otherwise.
    Effect.flatMap((invoked) =>
      Effect.match(
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- a method's result, whose services the surrounding runtime provides
        (Effect.isEffect(invoked) && !isStreamOnly(invoked)
          ? invoked
          : Effect.succeed(invoked)) as Effect.Effect<unknown, unknown>,
        {
          // `undefined` is an empty head, which `reviveHead` reads back.
          onSuccess: (result) =>
            result === undefined
              ? Stream.fromIterable(jsonFrame(""))
              : encodeFrames(splitValue(result)),
          onFailure: (error) =>
            encodeFrames(
              splitValue({
                _tag: ErrorTag,
                error: encodeRpcError(error),
              } satisfies RpcErrorEnvelope),
            ),
        },
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.succeed(
        Stream.fromIterable(
          jsonFrame(
            JSON.stringify({
              _tag: DefectTag,
              message: String(Cause.squash(cause)),
            } satisfies RpcDefect),
          ),
        ),
      ),
    ),
  );
  const respond = (body: Stream.Stream<Uint8Array>) => HttpServerResponse.stream(body, FRAMES);
  return options?.early
    ? Stream.succeed(frameHeader(OPEN_FRAME, 0)).pipe(
        Stream.concat(Stream.unwrap(frames)),
        respond,
        Effect.succeed,
      )
    : Effect.map(frames, respond);
};

/** What an {@link answerFramed} response carries; a typed failure is still its envelope. */
export const decodeFramedResponse = <E>(response: {
  readonly stream: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<unknown, E | RpcDecodeError> =>
  decodeFrames(response.stream, (head, bytes, member) =>
    Effect.try({
      try: () => reviveHead(head, bytes, member),
      catch: (cause) => new RpcDecodeError({ cause }),
    }),
  );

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
  const streamForm = call.pipe(
    Effect.map((value) => (Stream.isStream(value) ? value : Stream.succeed(value))),
    Stream.unwrap,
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
