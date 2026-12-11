import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import {
  encodeRpcError,
  StreamErrorTag,
  StreamTag,
  type RpcStreamEnvelope,
  type RpcStreamErrorMarker,
} from "./RpcEnvelope.ts";

// ---------------------------------------------------------------------------
// Stream encoding (server side): turn a typed Effect `Stream` into a wire
// byte stream, embedding any failure as a trailing error marker. Kept in its
// own module so Worker bridges can load it on demand without pulling HTTP or
// Socket codecs from `Rpc.ts`.
// ---------------------------------------------------------------------------

export const encodeStreamErrorMarker = (cause: Cause.Cause<unknown>): string => {
  const failReason = cause.reasons.find(Cause.isFailReason);
  const error = failReason ? encodeRpcError(failReason.error) : undefined;
  return (
    JSON.stringify({
      _tag: StreamErrorTag,
      error,
    } satisfies RpcStreamErrorMarker) + "\n"
  );
};

export const appendStreamErrors = <R>(s: Stream.Stream<string, unknown, R>) =>
  s.pipe(Stream.catchCause((cause) => cause.pipe(encodeStreamErrorMarker, Stream.succeed)));

export const toRpcStream = <A, E, R>(stream: Stream.Stream<A, E, R>) =>
  Effect.suspend(() => {
    // A peeled remainder is only valid while its scope is open. Transfer
    // that scope to the response body instead of closing it on return.
    const scope = Scope.makeUnsafe();
    const toBody = <BE>(body: Stream.Stream<Uint8Array, BE>) =>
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
          body: toBody((rest as Stream.Stream<Uint8Array, E>).pipe(Stream.prepend([head.value]))),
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
