import type { UnsupportedDockerfile } from "@alchemy.run/docker/BuildPlan";
import type { DockerfileSyntaxError } from "@alchemy.run/docker/DockerfileParser";
import type * as images from "@distilled.cloud/daytona/v2/images";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type { ImageAttributes, ImageContextUnsupported, ResolvedImageBuildInput } from "./Image.ts";
import type { buildImage } from "./internal/Images.ts";
import type { StateFailed, StateTimeout } from "./internal/Wait.ts";

export interface CreateImageInput extends Omit<ResolvedImageBuildInput, "contextUploadId"> {
  readonly name: string;
}

export interface CaptureImageInput {
  /** The running sandbox whose disk is captured. */
  readonly sandboxId: string;
  /** Project-unique image name. */
  readonly name: string;
}

export interface CreateImageClient {
  /**
   * Capture a running sandbox's disk as an image and wait until `ready`. Boot
   * new sandboxes from it with `CreateSandbox.create({ image: name })`. To keep
   * memory too, capture a snapshot with `CreateSnapshot` instead.
   */
  capture(
    input: CaptureImageInput,
  ): Effect.Effect<
    ImageAttributes,
    | images.CreateSandboxImageError
    | images.GetImageError
    | StateTimeout
    | StateFailed
    | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Build or pull an image and wait until `ready`. */
  create(
    input: CreateImageInput,
  ): Effect.Effect<
    ImageAttributes,
    | Effect.Error<ReturnType<typeof buildImage>>
    | ImageContextUnsupported
    | UnsupportedDockerfile
    | DockerfileSyntaxError
    | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Fetch an image by ID or name, or `undefined`. */
  get(
    idOrName: string,
  ): Effect.Effect<ImageAttributes | undefined, images.GetImageError, RuntimeContext>;
  /**
   * List the project's images, every page. Reads the search index, so an
   * image created a moment ago can take a few seconds to appear.
   */
  list(
    input?: Omit<images.SearchImagesRequest, "cursor">,
  ): Effect.Effect<ImageAttributes[], images.SearchImagesError | NameOutsidePrefix, RuntimeContext>;
  /** Search images with filters. */
  search(
    input?: images.SearchImagesRequest,
  ): Effect.Effect<
    images.ImageSearchPage,
    images.SearchImagesError | NameOutsidePrefix,
    RuntimeContext
  >;
  /**
   * List an image's builds, newest first: one per run of its Dockerfile on a
   * builder, with its status, duration and failure cause. An image pulled from
   * a registry or captured from a sandbox has none.
   */
  builds(
    idOrName: string,
  ): Effect.Effect<
    images.ImageBuild[],
    images.ListImageBuildsError | images.GetImageError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Get the build logs URL for an image. */
  buildLogsUrl(
    idOrName: string,
  ): Effect.Effect<
    images.BuildLogsUrl,
    images.GetImageBuildLogsUrlError | NameOutsidePrefix,
    RuntimeContext
  >;
  /**
   * Name an anonymous image (one a sandbox handle's `createImage` made
   * without a name), which makes it permanent. Daytona can't rename an image
   * that already has a name; that fails with `Conflict`.
   */
  name(
    imageId: string,
    name: string,
  ): Effect.Effect<ImageAttributes, images.UpdateImageError | NameOutsidePrefix, RuntimeContext>;
  /** Delete an image and wait until gone. Deleting a missing image succeeds. */
  delete(
    idOrName: string,
  ): Effect.Effect<
    void,
    images.DeleteImageError | images.GetImageError | StateTimeout | NameOutsidePrefix,
    RuntimeContext
  >;
}

export interface CreateImageOptions {
  /** Restrict created names to start with this prefix. */
  readonly prefix?: string;
}

/**
 * Build, pull, capture, search, and delete Daytona images at runtime from
 * any host (e.g. a warm base image per repository, or a disk-only checkpoint
 * of a running sandbox).
 *
 * Mints a project-wide {@link ApiKey} with `read:images`,
 * `write:images`, `delete:images`, and (for captures and `from` builds)
 * `read:sandboxes`, `write:sandboxes`, `delete:sandboxes`. Daytona signs no
 * workload identity a host could federate with, so the host gets its own key,
 * kept `Redacted` in its environment. Images created at runtime are not
 * deleted when the stack is destroyed.
 *
 * ### Binding to a Host
 * **Example:** A Worker that builds an image per repository and boots from it
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const images = yield* Daytona.CreateImage({ prefix: "repo-" });
 *     const sandboxes = yield* Daytona.CreateSandbox();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const request = yield* HttpServerRequest;
 *         const slug = new URL(request.url, "http://api").pathname.slice(1);
 *         const name = `repo-${slug}`;
 *         const image =
 *           (yield* images.get(name)) ??
 *           (yield* images.create({
 *             name,
 *             dockerfile: "FROM node:22-bookworm\nRUN npm i -g pnpm",
 *           }));
 *         const sandbox = yield* sandboxes.create({ image: image.name });
 *         return yield* HttpServerResponse.json({ sandboxId: sandbox.sandboxId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(Daytona.CreateImageHttp, Daytona.CreateSandboxHttp))),
 * ) {}
 * ```
 *
 * ### Building from a Registry Image or Dockerfile
 * **Example:** Pull a registry image
 * ```typescript
 * // init
 * const images = yield* Daytona.CreateImage({ prefix: "repo-" });
 * // runtime: waits until the image is `ready`
 * const image = yield* images.create({ name: "repo-alpine", image: "alpine:3.20" });
 * ```
 *
 * **Example:** Read the build logs of a slow image
 * ```typescript
 * // init
 * const images = yield* Daytona.CreateImage({ prefix: "repo-" });
 * // runtime
 * const logs = yield* images.buildLogsUrl("repo-acme");
 * ```
 *
 * **Example:** Check why the last build failed
 * ```typescript
 * // init
 * const images = yield* Daytona.CreateImage({ prefix: "repo-" });
 * // runtime: builds come newest first
 * const [last] = yield* images.builds("repo-acme");
 * if (last?.status === "failed") yield* Effect.logWarning(`${last.cause}: ${last.error}`);
 * ```
 *
 * ### Capturing a Sandbox's Disk
 * A captured image keeps the disk only. Capture a {@link CreateSnapshot}
 * instead to keep memory and running processes too.
 *
 * **Example:** Capture a prepared sandbox and boot new ones from it
 * ```typescript
 * // init
 * const images = yield* Daytona.CreateImage({ prefix: "repo-" });
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * const slug = "acme";
 * const sandbox = yield* sandboxes.getOrCreate(`repo-${slug}`);
 * yield* sandbox.exec("pnpm install", { cwd: "/home/daytona/repo" });
 * const image = yield* images.capture({ sandboxId: sandbox.sandboxId, name: `repo-${slug}-warm` });
 * const next = yield* sandboxes.create({ image: image.name });
 * ```
 *
 * @binding
 * @product Image
 */
export interface CreateImage extends Binding.Service<
  CreateImage,
  "Daytona.CreateImage",
  (options?: CreateImageOptions) => Effect.Effect<CreateImageClient>
> {}

export const CreateImage = Binding.Service<CreateImage>("Daytona.CreateImage");
