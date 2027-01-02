import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona/v2/images";
import * as regions from "@distilled.cloud/daytona/v2/regions";
import {
  checkMountSupport,
  collectMountCapabilities,
  mountInstallLines,
  type MountCapability,
} from "alchemy/Mount";
import { sha256Object } from "alchemy/Util/sha256";
import { shellQuote } from "alchemy/Util/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { ResolvedImageBuildInput } from "../Image.ts";
import { buildImage, capabilities, deleteImageById, getImage, waitForImage } from "./Images.ts";

/**
 * INTERNAL — the image a sandbox boots from when its bindings attach
 * `alchemy/Mount` capabilities. Registry-backed base images build via an
 * inline `FROM <ref>` Dockerfile; custom Daytona images (built from a
 * Dockerfile, named base, or capture) capture via `from` + `run` because
 * Daytona's Dockerfile builder pulls `FROM` references from public registries.
 */

export const MOUNT_SUPPORT = {
  fuse: true,
  nfs: false,
} as const;

export const isMountCapability = (entry: unknown): entry is MountCapability =>
  typeof entry === "object" && entry !== null && "install" in entry && "id" in entry;

export const capabilitiesOf = (
  bindings: ReadonlyArray<{ readonly data?: { readonly mounts?: ReadonlyArray<unknown> } }>,
) =>
  collectMountCapabilities(
    bindings.map((binding) => ({
      data: { mounts: (binding.data?.mounts ?? []).filter(isMountCapability) },
    })),
  );

export const installLinesOf = (caps: ReadonlyArray<MountCapability>) =>
  caps.length === 0 ? [] : ["USER root", ...mountInstallLines(caps)];

/**
 * Lower {@link MountCapability} Dockerfile instructions into sequential shell
 * commands suitable for `captureImage` (`POST /sandboxes/{id}/image`).
 */
export const installCommandsOf = Effect.fn(function* (caps: ReadonlyArray<MountCapability>) {
  const lines = mountInstallLines(caps);
  if (lines.length === 0) return [] as ReadonlyArray<string>;

  const parsed = yield* DockerfileParser.parse(`FROM scratch\n${lines.join("\n")}\n`);
  const stage = parsed.stages[0];
  if (stage === undefined) return [] as ReadonlyArray<string>;

  const env = new Map<string, string>();
  const commands: string[] = [];
  const violations: BuildPlan.Violation[] = [];

  for (const inst of stage.instructions) {
    if (inst._tag === "USER") {
      // `captureImage` boots the build sandbox as `user: "root"`.
      continue;
    }
    if (inst._tag === "ENV") {
      for (const [key, value] of inst.vars) env.set(key, value);
      continue;
    }
    if (inst._tag === "RUN") {
      if (inst.heredocs.length > 0 || inst.flags.some((f) => f.name === "mount")) {
        violations.push({
          line: inst.line,
          instruction: inst._tag,
          reason:
            "Mount capabilities captured onto a Daytona image cannot use RUN heredocs or --mount flags.",
        });
        continue;
      }
      const rawCommand =
        inst.command.form === "shell"
          ? inst.command.script.trim()
          : inst.command.argv.map(shellQuote).join(" ");
      if (rawCommand.length === 0) continue;
      const envPrefix =
        env.size === 0
          ? ""
          : `${Array.from(env.entries(), ([k, v]) => `export ${k}=${shellQuote(v)}`).join("; ")}; `;
      commands.push(`${envPrefix}${rawCommand}`);
      continue;
    }
    violations.push({
      line: inst.line,
      instruction: inst._tag,
      reason: `Mount capabilities captured onto a Daytona image support RUN, ENV, and USER instructions only (got ${inst._tag}).`,
    });
  }

  if (violations.length > 0) {
    return yield* new BuildPlan.UnsupportedDockerfile({
      target: capabilities.target,
      violations,
      message: violations.map((v) => `line ${v.line}: ${v.instruction}: ${v.reason}`).join("\n"),
    });
  }

  return commands as ReadonlyArray<string>;
});

export const checkSupport = (caps: ReadonlyArray<MountCapability>) => {
  const unsupported = checkMountSupport("Daytona.Sandboxes.Sandbox", caps, MOUNT_SUPPORT);
  return unsupported ? Effect.fail(unsupported) : Effect.void;
};

const BROAD_FALLBACK_REGIONS = new Set(["earth", "eu", "us"]);

/**
 * Resolve a leaf `region_id` suitable for image builds when a sandbox omits
 * `regionId` or specifies a region group (`"earth"`, `"eu"`, `"us"`).
 */
export const pickImageRegion = (
  inputRegionId: string | undefined,
  regionList: regions.RegionList,
  baseImage?: {
    readonly region_id?: string | null;
    readonly region_ids?: ReadonlyArray<string> | null;
  },
): string | undefined => {
  const groupIds = new Set<string>(regionList.regions.flatMap((r) => r.parent_region_ids));
  const isLeaf = (id: string) => !groupIds.has(id);

  const baseCandidates = [
    ...(baseImage?.region_id ? [baseImage.region_id] : []),
    ...(baseImage?.region_ids ?? []),
  ].filter(isLeaf);

  const defaultId = regionList.default_region_id ?? undefined;

  const pickDescendantLeaf = (groupId: string): string | undefined => {
    const leaves = regionList.regions.filter(
      (r) => r.parent_region_ids.includes(groupId) && isLeaf(r.id),
    );
    const pool = leaves.some((r) => r.available) ? leaves.filter((r) => r.available) : leaves;
    const poolIds = new Set(pool.map((r) => r.id));

    const fromBase = baseCandidates.find((id) => poolIds.has(id));
    if (fromBase !== undefined) return fromBase;
    if (defaultId !== undefined && poolIds.has(defaultId)) return defaultId;
    return pool[0]?.id ?? baseCandidates[0];
  };

  if (inputRegionId === undefined) {
    if (baseCandidates.length > 0) return baseCandidates[0];
    if (defaultId !== undefined && !isLeaf(defaultId)) return pickDescendantLeaf(defaultId);
    return undefined;
  }

  if (isLeaf(inputRegionId)) return inputRegionId;
  return pickDescendantLeaf(inputRegionId);
};

const resolveDerivedImageRegion = Effect.fn(function* (
  inputRegionId: string | undefined,
  baseImage?: images.Image,
) {
  const listed = yield* regions.listRegions({}).pipe(Effect.option);
  if (Option.isSome(listed)) {
    return pickImageRegion(inputRegionId, listed.value, baseImage);
  }
  if (inputRegionId !== undefined && !BROAD_FALLBACK_REGIONS.has(inputRegionId)) {
    return inputRegionId;
  }
  if (baseImage?.region_id && !BROAD_FALLBACK_REGIONS.has(baseImage.region_id)) {
    return baseImage.region_id;
  }
  return undefined;
});

type ResolvedBaseImage =
  | { readonly kind: "registry"; readonly ref: string; readonly image?: images.Image }
  | { readonly kind: "daytona"; readonly from: string; readonly image: images.Image };

const resolveBaseImage = Effect.fn(function* (image: string | undefined) {
  if (image !== undefined) {
    const existing = yield* getImage(image);
    if (existing === undefined) {
      return { kind: "registry", ref: image } satisfies ResolvedBaseImage;
    }
    const ready = existing.status === "ready" ? existing : yield* waitForImage(existing.id);
    if (ready.source?.type === "registry") {
      return { kind: "registry", ref: ready.source.ref, image: ready } satisfies ResolvedBaseImage;
    }
    return { kind: "daytona", from: ready.id, image: ready } satisfies ResolvedBaseImage;
  }
  // `GET /images` is not served (410 Gone); search lists the platform's images.
  const collected = yield* images.searchImages.items({ platform: "true" }).pipe(Stream.runCollect);
  const all = Array.from(collected);
  const def = all.find((i) => i.default) ?? all[0];
  if (def !== undefined) {
    if (def.source?.type === "registry") {
      return { kind: "registry", ref: def.source.ref, image: def } satisfies ResolvedBaseImage;
    }
    return { kind: "daytona", from: def.id, image: def } satisfies ResolvedBaseImage;
  }
  return { kind: "registry", ref: "node:22-bookworm" } satisfies ResolvedBaseImage;
});

/** Deterministic prefix shared by derived images generated for one sandbox generation. */
export const derivedImagePrefix = (sandboxName: string, instanceId: string) =>
  `${sandboxName.slice(0, 31)}-${instanceId.slice(0, 8)}-`.toLowerCase();

/** Build (or reuse) the generation-scoped derived Daytona image for a sandbox. */
export const ensureDerivedImage = Effect.fn(function* (input: {
  readonly sandboxName: string;
  readonly instanceId: string;
  readonly image: string | undefined;
  readonly regionId?: string;
  readonly labels: Record<string, string>;
  readonly caps: ReadonlyArray<MountCapability>;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const base = yield* resolveBaseImage(input.image);
  const buildRegionId = yield* resolveDerivedImageRegion(input.regionId, base.image);

  let spec: {
    readonly hash: string;
    readonly source: ResolvedImageBuildInput;
    readonly user: string | undefined;
  };
  if (base.kind === "registry") {
    const plan = yield* BuildPlan.plan(
      { dockerfile: { content: `FROM ${base.ref}\n` } },
      { capabilities, install: installLinesOf(input.caps) },
    );
    spec = {
      hash: plan.hash.slice(0, 12),
      source: {
        dockerfile: DockerfileParser.render(plan.dockerfile),
        regionId: buildRegionId,
        run: [],
      },
      user: undefined,
    };
  } else {
    const commands = yield* installCommandsOf(input.caps);
    const hash = yield* sha256Object({ baseImageId: base.from, commands });
    spec = {
      hash: hash.slice(0, 12),
      source: {
        from: base.from,
        run: [...commands],
        regionId: buildRegionId,
      },
      user: "root",
    };
  }

  const name =
    `${derivedImagePrefix(input.sandboxName, input.instanceId)}${spec.hash}`.toLowerCase();
  let existing = yield* getImage(name);
  if (existing !== undefined && existing.status === "failed") {
    yield* deleteImageById(existing.id);
    existing = undefined;
  }
  if (existing === undefined) {
    const built = yield* buildImage({
      name,
      source: spec.source,
      labels: input.labels,
      note: input.note,
      user: spec.user,
    });
    return { id: built.id, name: built.name ?? name, regionId: built.region_id };
  }
  const ready = existing.status === "ready" ? existing : yield* waitForImage(existing.id);
  return { id: ready.id, name: ready.name ?? name, regionId: ready.region_id };
});
