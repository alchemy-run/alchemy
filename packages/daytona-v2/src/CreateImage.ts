import type { UnsupportedDockerfile } from "@alchemy.run/docker/BuildPlan";
import type { DockerfileSyntaxError } from "@alchemy.run/docker/DockerfileParser";
import type * as images from "@distilled.cloud/daytona-v2/images";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { NameOutsidePrefix } from "./CreateVolume.ts";
import type {
  buildImage,
  ImageAttributes,
  ImageContextUnsupported,
  ResolvedImageBuildInput,
} from "./Image.ts";
import type { StateTimeout } from "./internal/Wait.ts";

export interface CreateImageInput extends Omit<ResolvedImageBuildInput, "contextUploadId"> {
  readonly name: string;
}

export interface CreateImageClient {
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
  /** List images in the project. */
  list(
    input?: Omit<images.ListImagesRequest, "cursor">,
  ): Effect.Effect<
    ImageAttributes[],
    images.ListImagesError | images.SearchImagesError,
    RuntimeContext
  >;
  /** Search images with filters. */
  search(
    input?: images.SearchImagesRequest,
  ): Effect.Effect<
    images.ImageSearchPage,
    images.SearchImagesError | NameOutsidePrefix,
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
 * Build, pull, search, and delete Daytona v2 images at runtime from any host
 * (e.g. a warm base image per repository).
 *
 * Mints a least-privilege {@link ProjectApiKey} with `read:images`,
 * `write:images`, `delete:images`, and (for `from` capture builds)
 * `read:sandboxes`, `write:sandboxes`, `delete:sandboxes`.
 *
 * ### Building a Repository Image on Demand
 * **Example:** Build once per repository and boot sandboxes from it
 * ```typescript
 * const images = yield* DaytonaV2.CreateImage({ prefix: "repo-" });
 * const base =
 *   (yield* images.get(`repo-${slug}`)) ??
 *   (yield* images.create({
 *     name: `repo-${slug}`,
 *     dockerfile: "FROM node:22-bookworm\nRUN npm i -g pnpm",
 *   }));
 * ```
 *
 * @binding
 * @product Image
 */
export interface CreateImage extends Binding.Service<
  CreateImage,
  "DaytonaV2.CreateImage",
  (options?: CreateImageOptions) => Effect.Effect<CreateImageClient>
> {}

export const CreateImage = Binding.Service<CreateImage>("DaytonaV2.CreateImage");
