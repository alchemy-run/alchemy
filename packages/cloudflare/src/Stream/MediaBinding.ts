import type * as cf from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type * as Binding from "../Workers/Binding.ts";
import { makeBindingLayer } from "../Workers/BindingLayer.ts";
import {
  Media,
  MediaError,
  type MediaClient,
  type MediaTransformationGenerator,
  type MediaTransformationResult,
  type MediaTransformer,
} from "./Media.ts";

/** The binding value produced by calling {@link Media} (declared on `env` or `yield*`-ed). */
export type MediaBinding = Binding.Binding<Media["key"], MediaClient, Media>;

/**
 * The layer that provides the Effect-native interface for the Cloudflare
 * Media Transformations binding.
 *
 * Provide it on the Worker effect (`Effect.provide(Cloudflare.Stream.MediaBinding)`)
 * so that yielding a {@link Media} binding attaches the native `media` binding
 * to the surrounding Worker at deploy time and, at runtime, resolves to the
 * Effect-native {@link MediaClient}.
 */
export const MediaBinding = makeBindingLayer<Media, cf.MediaBinding, MediaClient>(
  Media,
  (raw) =>
    ({
      raw,
      input: (stream) =>
        Effect.gen(function* () {
          const binding = yield* raw;
          const readable = yield* Stream.toReadableStreamEffect(stream);
          return wrapTransformer(
            binding.input(readable as unknown as cf.ReadableStream<Uint8Array>),
          );
        }),
    }) satisfies MediaClient,
);

const wrapTransformer = (raw: cf.MediaTransformer): MediaTransformer => ({
  raw,
  transform: (transform) => wrapGenerator(raw.transform(transform)),
  output: (options) => Effect.sync(() => wrapResult(raw.output(options))),
});

const wrapGenerator = (raw: cf.MediaTransformationGenerator): MediaTransformationGenerator => ({
  raw,
  output: (options) => Effect.sync(() => wrapResult(raw.output(options))),
});

const wrapResult = (raw: cf.MediaTransformationResult): MediaTransformationResult => ({
  raw,
  response: tryPromise(() => raw.response()),
  contentType: tryPromise(() => raw.contentType()),
  media: tryPromise(() => raw.media()),
});

const tryPromise = <T>(fn: () => Promise<T>): Effect.Effect<T, MediaError> =>
  Effect.tryPromise({
    try: fn,
    catch: (error: any) =>
      new MediaError({
        message: error?.message ?? "Unknown error",
        code: mediaErrorCode(error),
        cause: error,
      }),
  });

/**
 * The runtime `MediaError` carries a numeric `code`, but the error crosses an
 * RPC boundary into the Worker and arrives as a plain `Error` whose message
 * starts with `MEDIA_TRANSFORMATION_ERROR <code>:`. Read it from there.
 */
const mediaErrorCode = (error: any): number | undefined => {
  if (typeof error?.code === "number") return error.code;
  const match = /MEDIA_TRANSFORMATION_ERROR (\d+)/.exec(String(error?.message ?? ""));
  return match ? Number(match[1]) : undefined;
};
