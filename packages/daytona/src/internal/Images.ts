import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona/v2/images";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { ImageAttributes, ResolvedImageBuildInput } from "../Image.ts";
import { runCommand } from "./Process.ts";
import { waitForStatus, waitUntilGone } from "./Wait.ts";

/** Builder capabilities of Daytona's remote image builders. */
export const capabilities: BuildPlan.Capabilities = {
  target: "Daytona.Images.Image",
  buildArgs: false,
  secrets: false,
  platforms: ["linux/amd64", "linux/arm64"],
};

/** A runtime build's Dockerfile copies local files, which only deploy-time `context` can provide. */
export class ImageContextUnsupported extends Data.TaggedError("Daytona.ImageContextUnsupported")<{
  readonly line: string;
}> {
  override get message() {
    return `An image built at runtime can't copy local files (${this.line.trim()}). Declare it with Daytona.Image and a \`context\`, or fetch the files in a RUN step.`;
  }
}

/** A `run` command exited non-zero while capturing a warm image. */
export class ImageRunFailed extends Data.TaggedError("Daytona.ImageRunFailed")<{
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;
}> {
  override get message() {
    return `\`${this.command}\` exited ${this.exitCode} while capturing the image:\n${this.output.slice(-2000)}`;
  }
}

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
 * capture the filesystem as a permanent Daytona image.
 */
const captureImage = Effect.fn(function* (input: {
  readonly labels: Record<string, string>;
  readonly name: string;
  readonly from: string;
  readonly run: readonly string[];
  readonly regionId?: string;
  readonly user?: string;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const created = yield* Effect.acquireRelease(
    sandboxes.createSandbox({
      name: `${input.name.slice(0, 57)}-build`,
      image: input.from,
      region_id: input.regionId,
      ...(input.user !== undefined ? { user: input.user } : {}),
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
    observe: sandboxes.getSandbox({
      sandbox_id: created.id,
      wait_exact: "running",
      timeout_ms: 30_000,
    }),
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

/** Build or pull a Daytona image and wait until `ready`. */
export const buildImage = Effect.fn(function* (input: {
  readonly name: string;
  readonly source: ResolvedImageBuildInput;
  readonly labels: Record<string, string>;
  readonly note: (message: string) => Effect.Effect<void>;
  readonly user?: string;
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
      user: input.user,
      note: input.note,
    });
  }
  yield* input.note(
    source.contextUploadId !== undefined || source.dockerfile !== undefined
      ? `Building image ${name} on Daytona...`
      : `Creating image ${name} on Daytona...`,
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
