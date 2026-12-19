import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import * as Binding from "../Workers/Binding.ts";
import type { MediaBinding } from "./MediaBinding.ts";

const TypeId = "Cloudflare.Stream.Media" as const;
type TypeId = typeof TypeId;

/**
 * Error produced when a Media Transformations pipeline fails. Mirrors the
 * runtime `MediaError` (`code` is the Cloudflare Media Transformations error
 * code).
 */
export class MediaError extends Data.TaggedError("MediaError")<{
  message: string;
  code?: number;
  cause: unknown;
}> {}

/**
 * A Cloudflare Media Transformations binding for resizing videos, extracting
 * frames, spritesheets and audio inside Workers — a Worker-only binding with
 * no backing cloud resource.
 *
 * `Media` is a single value that is at once the `Binding.Service` tag, the
 * callable that produces a {@link MediaBinding}, and the type. Declare it on a
 * Worker's `env` (it flows through `InferEnv` → `cf.MediaBinding`) or `yield*`
 * it inside an Effect-native Worker to attach the binding and obtain the
 * {@link MediaClient}.
 *
 * There is no local emulation of Media Transformations: under `alchemy dev`
 * the binding always proxies to the real service, so dev needs Cloudflare
 * credentials. Transformations are billed to the account.
 *
 * ### Effect-style Worker (recommended)
 * **Example:** Resize the request body to 480 pixels wide
 * ```typescript
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * Cloudflare.Worker("VideoWorker", { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const media = yield* Cloudflare.Stream.Media("MEDIA");
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const video = yield* media.input(request.stream);
 *         const result = yield* video.transform({ width: 480 }).output({ mode: "video" });
 *         const response = yield* result.response;
 *         return HttpServerResponse.raw(response.body, {
 *           headers: { "content-type": yield* result.contentType },
 *         });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Cloudflare.Stream.MediaBinding)),
 * );
 * ```
 *
 * **Example:** Extract a still frame as a JPEG
 * ```typescript
 * const video = yield* media.input(request.stream);
 * const frame = yield* video.output({ mode: "frame", time: "2s", format: "jpg" });
 * const response = yield* frame.response;
 * ```
 *
 * ### Serving to a video player
 * **Example:** Store the result in the Cache API so `Range` requests work
 * ```typescript
 * // `response` always answers 200 with the whole file, ignoring `Range`.
 * // Native players need 206 responses, so store the output (Cache API or
 * // R2) and serve it from there.
 * const key = "https://media.internal/intro-480.mp4";
 * const response = yield* result.response;
 * yield* Effect.promise(() => caches.default.put(key, response));
 *
 * // Later requests carry the player's `Range` header and get 206 back.
 * const range = request.headers["range"];
 * const cached = yield* Effect.promise(() =>
 *   caches.default.match(new Request(key, { headers: range ? { range } : {} })),
 * );
 * ```
 *
 * ### Binding to a Worker (declarative)
 * **Example:** Declare the binding on `env`
 * ```typescript
 * export const Worker = Cloudflare.Worker("Worker", {
 *   main: "./src/worker.ts",
 *   env: { MEDIA: Cloudflare.Stream.Media() },
 * });
 *
 * export type WorkerEnv = Cloudflare.InferEnv<typeof Worker>;
 * //   { MEDIA: MediaBinding }
 *
 * // src/worker.ts
 * const result = env.MEDIA.input(request.body!)
 *   .transform({ width: 480 })
 *   .output({ mode: "video" });
 * return result.response();
 * ```
 *
 * ### Local development
 * **Example:** The binding proxies to the real service under `alchemy dev`
 * ```typescript
 * // No local emulation and no Alchemy.remote() needed: `alchemy dev` runs
 * // the Worker locally and sends each transformation to Cloudflare.
 * env: { MEDIA: Cloudflare.Stream.Media() }
 * ```
 *
 * @see https://developers.cloudflare.com/stream/transform-videos/bindings/
 *
 * @binding
 * @product Stream
 * @category Media
 */
export interface Media extends Binding.Service<Media, TypeId, MediaClient> {
  /**
   * @param name Binding name (logical id) — the `env` key it resolves to.
   * @default "MEDIA"
   */
  (name?: string): MediaBinding;
}

export const Media = Binding.Service<Media>({
  id: TypeId,
  defaultName: "MEDIA",
  toWorkerBinding: (binding) => ({
    type: "media",
    name: binding.name,
  }),
});

export const isMedia = (value: unknown): value is MediaBinding =>
  Binding.isBinding(value) && value.kind === TypeId;

/**
 * Effect-native client for a Cloudflare Media Transformations binding. Wraps
 * the runtime {@link cf.MediaBinding}.
 */
export interface MediaClient {
  /** Effect resolving to the raw Cloudflare runtime binding. */
  raw: Effect.Effect<cf.MediaBinding, never, RuntimeContext>;
  /**
   * Begin a transformation pipeline from a stream of video bytes.
   * `.transform(...)` is pure; `.output(...)` produces the result, whose
   * `response` / `contentType` / `media` run the transformation.
   */
  input<E = never, R = never>(
    stream: Stream.Stream<Uint8Array, E, R>,
  ): Effect.Effect<MediaTransformer, never, RuntimeContext | R>;
}

/**
 * Effect-native media transformer. `transform` is pure; `output` selects the
 * output mode.
 */
export interface MediaTransformer {
  raw: cf.MediaTransformer;
  /** Resize the input (`width`, `height`, `fit`). Pure. */
  transform(transform?: cf.MediaTransformationInputOptions): MediaTransformationGenerator;
  /** Select the output (`video`, `frame`, `spritesheet`, `audio`). */
  output(options?: cf.MediaTransformationOutputOptions): Effect.Effect<MediaTransformationResult>;
}

/** Effect-native handle to a transformed input, ready for `output`. */
export interface MediaTransformationGenerator {
  raw: cf.MediaTransformationGenerator;
  /** Select the output (`video`, `frame`, `spritesheet`, `audio`). */
  output(options?: cf.MediaTransformationOutputOptions): Effect.Effect<MediaTransformationResult>;
}

/**
 * Effect-native handle to a transformation result. The runtime runs the
 * transformation when the result is read, so each accessor fails with
 * {@link MediaError} if the input cannot be transformed.
 */
export interface MediaTransformationResult {
  raw: cf.MediaTransformationResult;
  /**
   * The transformed media as an HTTP response. It ignores `Range` and always
   * answers 200 with the whole file.
   */
  response: Effect.Effect<cf.Response, MediaError>;
  /** The MIME type of the output, e.g. `video/mp4` or `image/jpeg`. */
  contentType: Effect.Effect<string, MediaError>;
  /** The transformed media as a stream of bytes. */
  media: Effect.Effect<cf.ReadableStream<Uint8Array>, MediaError>;
}
