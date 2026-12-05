import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import type { InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona-v2/images";
import * as sandboxes from "@distilled.cloud/daytona-v2/sandboxes";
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
import { createInternalLabels } from "./internal/Labels.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { runCommand } from "./internal/Process.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import { waitForStatus, waitUntilGone } from "./internal/Wait.ts";
import type { Providers } from "./Providers.ts";

/** An image, by name or id. Accepts a `DaytonaV2.Image` or `{ name }`. */
export type ImageRef = { readonly name: string };

export interface ImageBuild {
  /** Build arguments baked into the Dockerfile's `ARG` defaults. */
  args?: Record<string, string>;
}

export interface ImageProps {
  /**
   * Project-unique image name. If omitted, a unique name is generated from
   * the stack, stage, and logical ID. Changing it replaces the image.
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
  /** Region to build the image in. Omit for the project/org default region. */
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
  /** Format version (2 for current Daytona v2 format). */
  formatVersion: number;
  /** When the image was created. */
  createdAt: string;
  /** Hash of everything the image was built from. */
  buildHash: string;
}

export type Image = Resource<
  "DaytonaV2.Image",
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
 * A Daytona v2 container or VM image that sandboxes boot from. Pull an OCI
 * image from a registry, build a Dockerfile (inline or with a local build
 * context uploaded via presigned URLs), clone a named image, or capture a
 * warm base after running setup commands in a temporary sandbox.
 *
 * Images are immutable in Daytona v2: changing the build inputs replaces the
 * image.
 *
 * ### Pulling a Registry Image
 * **Example:** Pull a public Node.js image
 * ```typescript
 * export const Node = DaytonaV2.Image("Node", {
 *   image: "node:22-bookworm",
 * });
 * ```
 *
 * ### Building from a Dockerfile
 * **Example:** Inline Dockerfile built on Daytona
 * ```typescript
 * export const Base = DaytonaV2.Image("Base", {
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
 * export const App = DaytonaV2.Image("App", {
 *   context: "./sandbox",
 *   build: { args: { NODE_ENV: "production" } },
 * });
 * ```
 *
 * ### Capturing a Warm Base
 * **Example:** Pre-clone a repo and install dependencies once
 * ```typescript
 * export const Warm = DaytonaV2.Image("Warm", {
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
 * const base = DaytonaV2.Image.lookup({ id: "base-macos" });
 * ```
 *
 * @resource
 * @product Image
 */
export const Image = declarable<Image>()(Resource<Image>("DaytonaV2.Image"));

/** Builder capabilities of Daytona v2's remote image builders. */
export const capabilities: BuildPlan.Capabilities = {
  target: "DaytonaV2.Image",
  buildArgs: false,
  secrets: false,
  platforms: ["linux/amd64", "linux/arm64"],
};

/** The image props name more than one source, or none. */
export class ImageSourceInvalid extends Data.TaggedError("DaytonaV2.ImageSourceInvalid")<{
  readonly message: string;
}> {}

/** A runtime build's Dockerfile copies local files, which only deploy-time `context` can provide. */
export class ImageContextUnsupported extends Data.TaggedError("DaytonaV2.ImageContextUnsupported")<{
  readonly line: string;
}> {
  override get message() {
    return `An image built at runtime can't copy local files (${this.line.trim()}). Declare it with DaytonaV2.Image and a \`context\`, or fetch the files in a RUN step.`;
  }
}

/** A `run` command exited non-zero while capturing a warm image. */
export class ImageRunFailed extends Data.TaggedError("DaytonaV2.ImageRunFailed")<{
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;
}> {
  override get message() {
    return `\`${this.command}\` exited ${this.exitCode} while capturing the image:\n${this.output.slice(-2000)}`;
  }
}

const hashSource = (value: object) => sha256Object(value);

const resolveImageRef = (ref: Ref<ImageRef> | string | undefined): string | undefined => {
  if (ref === undefined) return undefined;
  return typeof ref === "string" ? ref : resolved(ref).name;
};

/** Check a runtime inline Dockerfile for unsupported instructions or local COPY/ADD. */
export const checkRuntimeDockerfile = Effect.fn(function* (content: string) {
  const parsed = yield* DockerfileParser.parse(content);
  const { violations } = BuildPlan.check(parsed, capabilities, "linux/amd64");
  if (violations.length > 0) {
    return yield* new BuildPlan.UnsupportedDockerfile({
      target: capabilities.target,
      violations,
      message: violations.map((v) => `line ${v.line}: ${v.instruction}: ${v.reason}`).join("\n"),
    });
  }
  for (const stage of parsed.stages) {
    for (const instruction of stage.instructions) {
      if (instruction._tag !== "COPY" && instruction._tag !== "ADD") continue;
      if (instruction.flags.some((flag) => flag.name === "from")) continue;
      const local = instruction.sources.filter(
        (source) => !/^(https?:\/\/|git@)/.test(source) && !source.startsWith("<<"),
      );
      if (local.length > 0) return yield* new ImageContextUnsupported({ line: instruction.raw });
    }
  }
});

/** Resolve an image's declared source and compute a deterministic build hash. */
export const resolveImageSource = Effect.fn(function* (news: ImageProps) {
  const fromDockerfile = news.dockerfile !== undefined || news.context !== undefined;
  const sources = [news.image, news.baseImage, fromDockerfile ? true : undefined, news.from].filter(
    (s) => s !== undefined,
  );
  if (sources.length !== 1) {
    return yield* new ImageSourceInvalid({
      message:
        "DaytonaV2.Image takes exactly one of `image`, `baseImage`, `dockerfile`/`context`, or `from`",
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
    plan: plan?.hash,
    from: source.from,
    run: source.run,
    cpuArch: source.cpuArch,
    regionId: source.regionId,
  });
  return { source, plan, buildHash };
});

export const toImageAttributes = (img: images.Image, buildHash: string): ImageAttributes => ({
  imageId: img.id,
  name: img.name ?? img.id,
  status: img.status,
  class: img.class,
  origin: img.origin,
  regionId: img.region_id,
  regionIds: img.region_ids,
  bytes: img.bytes ?? undefined,
  formatVersion: img.format_version,
  createdAt: img.created_at,
  buildHash,
});

export const getImage = (idOrName: string) =>
  images.getImage({ id: idOrName }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const waitForImage = (idOrName: string) =>
  waitForStatus({
    kind: "image",
    id: idOrName,
    observe: images.getImage({ id: idOrName, wait: "ready", timeout_ms: 30_000 }),
    want: ["ready"],
    fail: ["failed"],
    reason: (img) => img.error,
    budget: "30 minutes",
  });

export const deleteImageById = Effect.fn(function* (idOrName: string) {
  yield* images.deleteImage({ id: idOrName }).pipe(Effect.catchTag("NotFound", () => Effect.void));
  yield* waitUntilGone(
    "image",
    idOrName,
    getImage(idOrName).pipe(Effect.map((img) => img !== undefined)),
    "5 minutes",
  );
});

/**
 * Boot a temporary sandbox from `from`, run `run` commands inside it, and
 * capture the filesystem as a permanent Daytona v2 image.
 */
export const captureImage = Effect.fn(function* (input: {
  readonly labels: Record<string, string>;
  readonly name: string;
  readonly from: string;
  readonly run: readonly string[];
  readonly regionId?: string;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const created = yield* Effect.acquireRelease(
    sandboxes.createSandbox({
      name: `${input.name.slice(0, 57)}-build`,
      image: input.from,
      region_id: input.regionId,
      labels: { ...input.labels, "alchemy.role": "image-build" },
      lifecycle_policy: { timeout_seconds: 3600, on_timeout: "delete" },
      wait_seconds: 30,
    }),
    (sbx) =>
      sandboxes.deleteSandbox({ sandbox_id: sbx.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        Effect.ignore,
      ),
  );
  const running = yield* waitForStatus({
    kind: "sandbox",
    id: created.id,
    observe: sandboxes.getSandbox({ sandbox_id: created.id, wait: "running", timeout_ms: 30_000 }),
    want: ["running"],
    fail: ["failed", "lost", "deleted"],
    reason: (s) => s.error,
    budget: "10 minutes",
  });
  for (const command of input.run) {
    yield* input.note(`Running \`${command}\` in image build sandbox...`);
    const result = yield* runCommand(running.id, running.toolbox_proxy_url, {
      command,
      timeoutMs: 1_800_000,
    });
    if (result.exitCode !== 0) {
      return yield* new ImageRunFailed({
        command,
        exitCode: result.exitCode,
        output: result.output,
      });
    }
  }
  yield* input.note(`Capturing image ${input.name}...`);
  const op = yield* images.createSandboxImage({
    sandbox_id: running.id,
    name: input.name,
  });
  return yield* waitForImage(op.id);
}, Effect.scoped);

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

/** Build or pull a Daytona v2 image and wait until `ready`. */
export const buildImage = Effect.fn(function* (input: {
  readonly name: string;
  readonly source: ResolvedImageBuildInput;
  readonly labels: Record<string, string>;
  readonly note: (message: string) => Effect.Effect<void>;
  /** When false, a 409 Conflict is re-thrown rather than adopting an existing image. */
  readonly adoptOnConflict?: boolean;
}) {
  const { name, source } = input;
  if (source.from !== undefined) {
    return yield* captureImage({
      labels: input.labels,
      name,
      from: source.from,
      run: source.run ?? [],
      regionId: source.regionId,
      note: input.note,
    });
  }
  yield* input.note(
    source.contextUploadId !== undefined || source.dockerfile !== undefined
      ? `Building image ${name} on Daytona v2...`
      : `Creating image ${name} on Daytona v2...`,
  );
  const op = yield* images
    .createImage({
      name,
      source:
        source.image !== undefined
          ? { type: "registry", ref: source.image }
          : source.baseImage !== undefined
            ? { type: "named", name: source.baseImage }
            : undefined,
      dockerfile: source.contextUploadId === undefined ? source.dockerfile : undefined,
      context_upload_id: source.contextUploadId,
      cpu_arch: source.cpuArch,
      region_id: source.regionId,
    })
    .pipe(
      Effect.map((created) => created.id),
      Effect.catchTag(["ImageNameTaken", "Conflict"], (err) =>
        input.adoptOnConflict === false
          ? Effect.fail(err)
          : getImage(name).pipe(
              Effect.flatMap((found) =>
                found !== undefined && found.status !== "failed" && found.status !== "deleting"
                  ? Effect.succeed(found.id)
                  : Effect.fail(err),
              ),
            ),
      ),
    );
  return yield* waitForImage(op);
});

export const ImageProvider = () =>
  Provider.effect(
    Image,
    Effect.succeed({
      stables: ["imageId", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* images.listImages.items({ platform: "false", anonymous: false }).pipe(
          Stream.catchTag("Gone", () =>
            images.searchImages.items({ platform: "false", anonymous: false }),
          ),
          Stream.runCollect,
        );
        return Array.from(all).map((img) => toImageAttributes(img, ""));
      }),
      diff: Effect.fn(function* ({ id, news, output }) {
        if (!isResolved(news) || output === undefined) return undefined;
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
