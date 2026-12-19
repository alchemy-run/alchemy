/**
 * `@alchemy.run/frontend-frameworks/vocs/bunny` — the bunny.net deploy
 * target and framework module for Vocs (`Bunny.Website.Vocs`).
 *
 * A Vocs site on bunny.net is assets-only: the project sets
 * `renderStrategy: "full-static"` in `vocs.config.*`, the build prerenders
 * every page, and the client directory is the whole site. Vocs' server
 * does not fit an Edge Script: bundled into the one module a script is, it
 * measures 33 MB (26 MB minified) against bunny.net's 10 MB limit
 * (vocs 2.11, 2026-12-19; the OpenAPI page, the playground and the syntax
 * grammars account for most of it).
 *
 * The build runs the Vocs (Waku RSC) pipeline under Node in a child
 * process. Vocs writes `/guide` to `guide.html`, which a storage zone
 * cannot serve at `/guide`, so each page is copied to `guide/index.html`.
 *
 * `alchemy dev` runs Vocs' own Vite dev server, like the Node module.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { runBuildChild } from "../core/BuildChild.ts";
import type { BuildOutput } from "../core/BuildOutput.ts";
import { mirrorHtmlPages } from "../core/BunnyServe.ts";
import { DeployTargetError } from "../core/DeployTarget.ts";
import { Framework } from "../core/Framework.ts";
import {
  make as makeNode,
  makeNodeTarget,
  type VocsNodeFrameworkOptions,
  type VocsNodeTargetConfig,
} from "./node.ts";
import type { VocsTarget } from "./Target.ts";
import { make as makeVocsLayer } from "./Vocs.ts";

export interface VocsBunnyBuildChildConfig {
  readonly root: string;
}

const fail = (message: string, cause?: unknown) =>
  new DeployTargetError({ platform: "bunny", message, cause });

/** Keep the prerendered client directory and drop the server the Node target wrote. */
const finishStaticOutput = (output: BuildOutput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const client = output.clientDirectory;
    if (client === undefined || !(yield* fs.exists(path.join(client, "index.html")))) {
      return yield* fail(
        'The Vocs build prerendered no pages. Set renderStrategy: "full-static" in vocs.config: Vocs\' server is larger than the 10 MB a bunny.net Edge Script may be, so the site is deployed as static files.',
      );
    }
    yield* mirrorHtmlPages(client);
    return { ...output, serverModules: undefined, nodeServe: undefined } satisfies BuildOutput;
  }).pipe(
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(fail("Failed to prepare the prerendered Vocs pages.", cause)),
    ),
  );

/** Runs inside the build child: the Node adapter build, then the static pages. */
export const buildInChild = (config: VocsBunnyBuildChildConfig) =>
  Effect.gen(function* () {
    const framework = yield* Framework.pipe(
      Effect.provide(
        makeVocsLayer({ root: config.root, target: { ...makeNodeTarget(), build: undefined } }),
      ),
    );
    return yield* framework.build({ root: config.root }).pipe(Effect.flatMap(finishStaticOutput));
  });

/** Vocs' prerendered output for a bunny.net storage zone. */
export const target = (config?: VocsNodeTargetConfig): VocsTarget<VocsNodeTargetConfig> => ({
  ...makeNodeTarget(config),
  platform: "bunny",
  build: (context) =>
    runBuildChild({
      // Vocs' build exhausts memory under Bun.
      runtime: "node",
      module: import.meta.url,
      rootDir: context.root,
      config: { root: context.root } satisfies VocsBunnyBuildChildConfig,
      framework: "vocs",
      env: context.env,
    }).pipe(Effect.mapError((cause) => fail(cause.message, cause))),
});

export default target;

/**
 * Framework-module contract for `Bunny.Website.Vocs` (`make(...)` returns
 * `{ build, dev }`): Vocs' own dev server, and the prerendered build.
 */
export const make = (options: VocsNodeFrameworkOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const node = yield* makeNode(options);
    const build = target().build!;
    return {
      dev: node.dev,
      build: (buildOptions?: {
        readonly root?: string;
        readonly env?: Record<string, string> | undefined;
      }): Effect.Effect<BuildOutput, DeployTargetError> =>
        Effect.gen(function* () {
          const root = yield* Effect.sync(() =>
            path.resolve(buildOptions?.root ?? options.root ?? process.cwd()),
          );
          return yield* build({ root, framework: "vocs", env: buildOptions?.env });
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
    };
  });
