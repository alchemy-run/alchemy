import * as BuildPlan from "@alchemy.run/docker/BuildPlan";
import {
  makeContainerBootstrap,
  resolveContainerRuntime,
  type ContainerRuntime,
} from "@alchemy.run/docker/ContainerRuntime";
import { makeServiceBunBootstrap } from "@alchemy.run/docker/ServiceImage";
import type * as Bundle from "alchemy/Bundle/Bundle";
import * as Effect from "effect/Effect";
import { stageBuild, type BuildLikeProps } from "./build.ts";
import type { Transport } from "./host.ts";
import { QuadletStageError, type ReadBuildSource, type StageFile } from "./stage.ts";

/** The props that bundle a program into the image a container runs. */
export interface MainSource {
  /** The program's entry, usually `import.meta.url`. */
  main: string;
  runtime?: ContainerRuntime;
  port?: number;
  handler?: string;
  bundle?: Bundle.BundleConfig;
  /** Registry reference of the environment image: the generated Dockerfile's `FROM`. */
  image?: string;
  /** An environment Dockerfile, as a path or inline content. */
  dockerfile?: string | { readonly content: string };
  /** The build context of an environment Dockerfile path. */
  context?: string;
  /** Set when the container was declared without an implementation: `main` is its own entry. */
  isExternal?: boolean;
}

/** The files and Dockerfile of the image a bundled program runs in. */
const planMain = Effect.fn("quadlet.planMain")(function* (source: MainSource) {
  const handler = source.handler ?? "default";
  const runtime = yield* resolveContainerRuntime(source.runtime);
  // A program with no implementation is its own entry: bundle it as it is.
  const bootstrap = source.isExternal
    ? undefined
    : runtime.preset === "bun"
      ? makeServiceBunBootstrap(handler)
      : makeContainerBootstrap(
          runtime.platformModule,
          "alchemy/Runtime/ContainerProcess",
          handler,
          "server",
        );
  return yield* BuildPlan.plan(
    {
      main: source.main,
      runtime: source.runtime,
      image: source.image,
      dockerfile: source.dockerfile,
      context: source.context,
      handler: source.handler,
      build: source.bundle,
    },
    {
      capabilities: { target: "Quadlet.Container" },
      port: source.port,
      bootstrap,
      runtime,
    },
  );
});

/**
 * Bundle `main` and read the build it produces: the Dockerfile (an environment
 * preamble plus the bundle's layer) and every file it copies, with the bundle
 * under `__alchemy__/`.
 */
export const readMainSource = (source: MainSource) =>
  Effect.gen(function* () {
    const plan = yield* planMain(source);
    const files: StageFile[] = [];
    const directories = new Set<string>();
    for (const file of plan.files) {
      const segments = file.path.split("/");
      for (let length = 1; length < segments.length; length++) {
        directories.add(segments.slice(0, length).join("/"));
      }
      files.push({
        path: file.path,
        mode: file.mode,
        bytes: yield* BuildPlan.readContextFile(file),
      });
    }
    return {
      files: [
        ...[...directories]
          .sort()
          .map((path): StageFile => ({ path, mode: 0o755, bytes: undefined })),
        ...files,
      ],
      dockerfile: new TextEncoder().encode(BuildPlan.render(plan)),
    } satisfies ReadBuildSource;
  }).pipe(
    Effect.mapError(
      (error) =>
        new QuadletStageError({
          path: source.main,
          message: `Cannot build the image for '${source.main}': ${"message" in error ? error.message : String(error)}`,
        }),
    ),
  );

/** Describe the staged directory of a bundled program's build. */
export const prepareMain = (
  props: BuildLikeProps,
  source: MainSource,
  stageKind: string,
  name: string,
  transport: Transport,
) =>
  Effect.gen(function* () {
    return yield* stageBuild(props, stageKind, name, transport, yield* readMainSource(source));
  });
