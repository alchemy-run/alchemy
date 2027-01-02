import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import type { InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona/v2/images";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256Object } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { uploadBuildContext } from "./internal/BuildContext.ts";
import { declarable } from "./internal/Declared.ts";
import {
  buildImage,
  capabilities,
  deleteImageById,
  getImage,
  ImageContextUnsupported,
  ImageRunFailed,
  toImageAttributes,
  waitForImage,
} from "./internal/Images.ts";
import { createInternalLabels } from "./internal/Labels.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { parentPending } from "./internal/Pending.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import { waitUntilGone } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** An image, by name or id. Accepts a `Daytona.Image` or `{ name }`. */
export type ImageRef = { readonly name: string };

export interface ImageBuild {
  /** Build arguments baked into the Dockerfile's `ARG` defaults. */
  args?: Record<string, string>;
}

export interface ImageProps {
  /**
   * Project-unique image name. If omitted, a unique name is generated from
   * the stack, stage, and logical ID. Changing it replaces the image: Daytona
   * refuses to rename a named image.
   */
  name?: string;
  /**
   * OCI registry image reference to pull (e.g. `node:22-bookworm` or
   * `ghcr.io/acme/dev@sha256:...`). Exclusive with `baseImage`,
   * `dockerfile`/`context`, and `from`.
   */
  image?: string;
  /**
   * Existing project image to alias/clone from (`source: { type: "named" }`).
   * Exclusive with `image`, `dockerfile`/`context`, and `from`.
   */
  baseImage?: Ref<ImageRef>;
  /**
   * Dockerfile to build on Daytona's builders: a path (relative to cwd) or
   * inline content (`Dockerfile.inline`). Exclusive with `image`, `baseImage`,
   * and `from`.
   * @default `${context}/Dockerfile` when `context` is set
   */
  dockerfile?: string | InlineDockerfile;
  /**
   * Local build context directory. Files reached by `COPY`/`ADD` (respecting
   * `.dockerignore`) are archived and uploaded via `POST /build-contexts`.
   */
  context?: string;
  /** Build options for `dockerfile` / `context`. */
  build?: ImageBuild;
  /**
   * Build a warm base image by booting a temporary sandbox from `from`,
   * running `run` commands inside it, and capturing the filesystem as an
   * image (`POST /sandboxes/{id}/image`). Exclusive with `image`, `baseImage`,
   * and `dockerfile`/`context`.
   */
  from?: Ref<ImageRef> | string;
  /**
   * Shell commands run sequentially in the temporary `from` sandbox before
   * capturing the image. Non-zero exit fails the deploy.
   */
  run?: string[];
  /** CPU architecture: `"amd64"` or `"arm64"`. Omit for the region default. */
  cpuArch?: string;
  /**
   * Region to build the image in. Omit for the project/org default region.
   * Daytona refuses region groups such as `earth`, `eu`, or `us` for an image;
   * name a leaf region, such as `eu-central-fra-1` or `us-east-1`.
   */
  regionId?: string;
}

export interface ImageAttributes {
  /** Image ID (`img_...`). */
  imageId: string;
  /** Image name. */
  name: string;
  /** Build status (`ready` once usable). */
  status: string;
  /** Sandbox class supported by the image (`linux`, `macos`, `windows`). */
  class: string;
  /** Image origin (`registry`, `dockerfile`, `capture`, …). */
  origin: string;
  /** Home region ID. */
  regionId: string;
  /** Every region where the image is available. */
  regionIds: string[];
  /** Image size in bytes, once built. */
  bytes: number | undefined;
  /** Format version (2 for current Daytona format). */
  formatVersion: number;
  /** When the image was created. */
  createdAt: string;
  /** Hash of everything the image was built from. */
  buildHash: string;
}

export type Image = Resource<
  "Daytona.Images.Image",
  ImageProps,
  ImageAttributes,
  never,
  Providers,
  ImageLookup
>;

/** Props for {@link Image.lookup}: find an image by ID or name. */
export interface ImageLookup {
  /** Image ID (`img_...`) or name. */
  id: string;
}

/**
 * A Daytona container or VM image that sandboxes boot from. Pull an OCI
 * image from a registry, build a Dockerfile (inline or with a local build
 * context uploaded via presigned URLs), clone a named image, or capture a
 * warm base after running setup commands in a temporary sandbox.
 *
 * Images are immutable in Daytona: changing the build inputs replaces the
 * image.
 *
 * ### Pulling a Registry Image
 * **Example:** Pull a public Node.js image
 * ```typescript
 * export const Node = Daytona.Image("Node", {
 *   image: "node:22-bookworm",
 * });
 * ```
 *
 * ### Building from a Dockerfile
 * **Example:** Inline Dockerfile built on Daytona
 * ```typescript
 * export const Base = Daytona.Image("Base", {
 *   dockerfile: Dockerfile.inline`
 *     FROM node:22-bookworm
 *     RUN apt-get update && apt-get install -y git ripgrep
 *   `,
 * });
 * ```
 *
 * ### Building a Context Directory
 * **Example:** Upload a Dockerfile and its copied files
 * ```typescript
 * export const App = Daytona.Image("App", {
 *   context: "./sandbox",
 *   build: { args: { NODE_ENV: "production" } },
 * });
 * ```
 *
 * ### Capturing a Warm Base
 * **Example:** Pre-clone a repo and install dependencies once
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export const Warm = Daytona.Image("Warm", {
 *   from: Base,
 *   run: [
 *     "git clone https://github.com/alchemy-run/alchemy /home/daytona/alchemy",
 *     "cd /home/daytona/alchemy && pnpm install",
 *   ],
 * });
 * ```
 *
 * ### Looking up an Existing Image
 * **Example:** Reference a platform or prebuilt image
 * ```typescript
 * const base = Daytona.Image.lookup({ id: "base-macos" });
 * ```
 *
 * @resource
 * @product Image
 */
export const Image = declarable<Image>()(Resource<Image>("Daytona.Images.Image"));

export { ImageContextUnsupported, ImageRunFailed };

/** The image props name more than one source, or none. */
export class ImageSourceInvalid extends Data.TaggedError("Daytona.ImageSourceInvalid")<{
  readonly message: string;
}> {}

const hashSource = (value: object) => sha256Object(value);

/** The ID of an upstream `Daytona.Image`, when the ref carries one (a `{ name }` stub doesn't). */
const imageIdOf = (ref: Ref<ImageRef> | string | undefined): string | undefined => {
  const value = ref === undefined || typeof ref === "string" ? undefined : resolved(ref);
  return value !== undefined && "imageId" in value && typeof value.imageId === "string"
    ? value.imageId
    : undefined;
};

const resolveImageRef = (ref: Ref<ImageRef> | string | undefined): string | undefined => {
  if (ref === undefined) return undefined;
  return typeof ref === "string" ? ref : resolved(ref).name;
};

/** Resolve an image's declared source and compute a deterministic build hash. */
const resolveImageSource = Effect.fn(function* (news: ImageProps) {
  const fromDockerfile = news.dockerfile !== undefined || news.context !== undefined;
  const sources = [news.image, news.baseImage, fromDockerfile ? true : undefined, news.from].filter(
    (s) => s !== undefined,
  );
  if (sources.length !== 1) {
    return yield* new ImageSourceInvalid({
      message:
        "Daytona.Image takes exactly one of `image`, `baseImage`, `dockerfile`/`context`, or `from`",
    });
  }
  const platform = news.cpuArch === "arm64" ? "linux/arm64" : "linux/amd64";
  const plan = fromDockerfile
    ? yield* BuildPlan.plan(
        { dockerfile: news.dockerfile, context: news.context, build: { args: news.build?.args } },
        { capabilities, platform },
      )
    : undefined;
  const baseImage = news.baseImage ? resolved(news.baseImage).name : undefined;
  const from = resolveImageRef(news.from);
  const source = {
    image: news.image,
    baseImage,
    dockerfile: plan ? DockerfileParser.render(plan.dockerfile) : undefined,
    from,
    run: news.run ?? [],
    cpuArch: news.cpuArch,
    regionId: news.regionId,
  };
  const buildHash = yield* hashSource({
    image: source.image,
    baseImage: source.baseImage,
    // An upstream image rebuilt under the same name has a new ID.
    baseImageId: imageIdOf(news.baseImage),
    fromId: imageIdOf(news.from),
    plan: plan?.hash,
    from: source.from,
    run: source.run,
    cpuArch: source.cpuArch,
    regionId: source.regionId,
  });
  return { source, plan, buildHash };
});

export interface ResolvedImageBuildInput {
  readonly image?: string;
  readonly baseImage?: string;
  readonly dockerfile?: string;
  readonly contextUploadId?: string;
  readonly from?: string;
  readonly run?: readonly string[];
  readonly cpuArch?: string;
  readonly regionId?: string;
}

export const ImageProvider = () =>
  Provider.effect(
    Image,
    Effect.succeed({
      // A name change replaces an image, so `name` is stable across updates too.
      stables: ["imageId", "name", "createdAt"],
      list: Effect.fn(function* () {
        // `GET /images` is not served (410 Gone); search lists the same images.
        const all = yield* images.searchImages
          .items({ platform: "false", anonymous: false })
          .pipe(Stream.runCollect);
        return Array.from(all).map((img) => toImageAttributes(img, ""));
      }),
      diff: Effect.fn(function* ({ id, news, output }) {
        if (output === undefined) return undefined;
        // An upstream image's identity is stable, so an unresolved `baseImage` or
        // `from` on an existing image means it is being rebuilt: build again from it.
        const props = news as ImageProps;
        if (parentPending(props.baseImage) || parentPending(props.from)) {
          return {
            action: "replace",
            // Create first only with a generated name. An explicit name that is
            // pending may resolve back to the same name: created first, the
            // replacement would find and keep the old image, which cleanup
            // then deletes. Deleting first can leave no image if the deploy
            // fails before the rebuild; the next deploy then finds none and
            // creates it again.
            deleteFirst:
              props.name !== undefined && (!isResolved(props.name) || props.name === output.name),
          } as const;
        }
        if (!isResolved(news)) return undefined;
        const name = yield* resolveName(
          id,
          news.name,
          news.name === undefined ? output.name : undefined,
        );
        const { buildHash } = yield* resolveImageSource(news);
        // When an image was adopted (`output.buildHash === ""`), treat the build hash
        // as unknown so adoption converges without forcing a delete-first replace.
        if (name !== output.name || (output.buildHash !== "" && buildHash !== output.buildHash)) {
          // A generated name gets a fresh physical name per generation, so the
          // replacement can be created first and the old one deleted after its
          // dependents move (Daytona refuses to delete an image a sandbox uses).
          // Only a user-chosen name that stays the same must delete first.
          return {
            action: "replace",
            deleteFirst: news.name !== undefined && name === output.name,
          } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getImage(id);
        return found === undefined ? undefined : toImageAttributes(found, "");
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const name = yield* resolveName(id, olds?.name, output?.name);
        const byId = output ? yield* getImage(output.imageId) : undefined;
        const found = byId ?? (yield* getImage(name));
        if (found === undefined) return undefined;
        const isSameId = output !== undefined && found.id === output.imageId;
        const attrs = toImageAttributes(found, isSameId ? output.buildHash : "");
        return (yield* isOwnedName(id, found.name ?? found.id, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "imageId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output, session }) {
        const name = yield* resolveName(id, news.name, output?.name);
        const { source, plan, buildHash } = yield* resolveImageSource(news);
        const ownedByName = yield* isOwnedName(id, name, false);

        // Observe — reuse by saved/adopted ID, or by name only when generated by this stack.
        const byId = output ? yield* getImage(output.imageId) : undefined;
        const current = byId ?? (yield* getImage(name));
        const canReuseCurrent =
          current !== undefined &&
          current.name === name &&
          ((output !== undefined && current.id === output.imageId) || ownedByName);
        if (canReuseCurrent && current.status !== "failed" && current.status !== "deleting") {
          if (current.format_outdated) {
            yield* images.changeImageFormat({ id: current.id });
          }
          const ready =
            current.status === "ready" && !current.format_outdated
              ? current
              : yield* waitForImage(current.id);
          return toImageAttributes(ready, output?.buildHash || buildHash);
        }

        // Wait for deleting build or remove failed build holding the same name before recreating.
        if (current !== undefined && current.status === "deleting") {
          yield* waitUntilGone(
            "image",
            current.id,
            getImage(current.id).pipe(Effect.map((img) => img !== undefined)),
            "5 minutes",
          );
        } else if (canReuseCurrent && current.status === "failed") {
          yield* deleteImageById(current.id);
        }

        // Ensure — upload context files when the Dockerfile copies local files.
        for (const warning of plan?.warnings ?? []) yield* session.note(warning);
        let contextUploadId: string | undefined;
        let regionId = source.regionId;
        if (plan !== undefined && plan.files.length > 0) {
          yield* session.note(`Uploading build context for ${name}...`);
          const uploaded = yield* uploadBuildContext(plan, source.regionId);
          contextUploadId = uploaded.uploadId;
          regionId = uploaded.regionId;
        }

        const built = yield* buildImage({
          name,
          source: {
            ...source,
            contextUploadId,
            regionId,
          },
          labels: yield* createInternalLabels(id),
          note: session.note,
          adoptOnConflict: ownedByName,
        });
        return toImageAttributes(built, buildHash);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* deleteImageById(output.imageId);
      }),
    }),
  );
