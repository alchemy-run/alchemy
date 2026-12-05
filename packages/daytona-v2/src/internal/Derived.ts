import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import * as DockerfileParser from "@alchemy.run/docker/DockerfileParser";
import * as images from "@distilled.cloud/daytona-v2/images";
import {
  checkMountSupport,
  collectMountCapabilities,
  mountInstallLines,
  type MountCapability,
} from "alchemy/Mount";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { buildImage, capabilities, deleteImageById, getImage, waitForImage } from "../Image.ts";

/**
 * INTERNAL — the image a sandbox boots from when its bindings attach
 * `alchemy/Mount` capabilities: `FROM` the base image plus the capabilities'
 * install lines, built on Daytona v2 and deleted with the sandbox.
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

export const checkSupport = (caps: ReadonlyArray<MountCapability>) => {
  const unsupported = checkMountSupport("DaytonaV2.Sandbox", caps, MOUNT_SUPPORT);
  return unsupported ? Effect.fail(unsupported) : Effect.void;
};

const baseImageRefOf = Effect.fn(function* (image: string | undefined) {
  if (image !== undefined) {
    const existing = yield* getImage(image);
    if (existing?.source?.type === "registry") return existing.source.ref;
    return existing?.name ?? image;
  }
  const all = Array.from(
    yield* images.listImages.items({ platform: "true" }).pipe(
      Stream.catchTag("Gone", () => images.searchImages.items({ platform: "true" })),
      Stream.runCollect,
    ),
  );
  const def = all.find((i) => i.default) ?? all[0];
  if (def?.source?.type === "registry") return def.source.ref;
  return def?.name ?? "node:22-bookworm";
});

/** Deterministic prefix shared by derived images generated for one sandbox generation. */
export const derivedImagePrefix = (sandboxName: string, instanceId: string) =>
  `${sandboxName.slice(0, 31)}-${instanceId.slice(0, 8)}-`.toLowerCase();

/** Build (or reuse) the generation-scoped derived Daytona v2 image for a sandbox. */
export const ensureDerivedImage = Effect.fn(function* (input: {
  readonly sandboxName: string;
  readonly instanceId: string;
  readonly image: string | undefined;
  readonly regionId?: string;
  readonly labels: Record<string, string>;
  readonly caps: ReadonlyArray<MountCapability>;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const baseRef = yield* baseImageRefOf(input.image);
  const plan = yield* BuildPlan.plan(
    { dockerfile: { content: `FROM ${baseRef}\n` } },
    { capabilities, install: installLinesOf(input.caps) },
  );
  const name =
    `${derivedImagePrefix(input.sandboxName, input.instanceId)}${plan.hash.slice(0, 12)}`.toLowerCase();
  let existing = yield* getImage(name);
  if (existing !== undefined && existing.status === "failed") {
    yield* deleteImageById(existing.id);
    existing = undefined;
  }
  if (existing === undefined) {
    const built = yield* buildImage({
      name,
      source: {
        dockerfile: DockerfileParser.render(plan.dockerfile),
        regionId: input.regionId,
        run: [],
      },
      labels: input.labels,
      note: input.note,
    });
    return { id: built.id, name: built.name ?? name };
  }
  const ready = existing.status === "ready" ? existing : yield* waitForImage(existing.id);
  return { id: ready.id, name: ready.name ?? name };
});
