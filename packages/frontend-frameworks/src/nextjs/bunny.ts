/**
 * `@alchemy.run/frontend-frameworks/nextjs/bunny` — Next.js on bunny.net
 * (`Bunny.Website.Nextjs`). No OpenNext.
 *
 * Next's server cannot be an Edge Script: it loads its manifests, pages and
 * `node_modules` from disk at run time and evaluates manifests with
 * `node:vm`, which the Edge Scripting runtime refuses. So the server is the
 * Node target's (`./node.ts`: `next build`, then `serve-node.mjs` around
 * `next({ dev: false })`), run in a Magic Containers application, and this
 * target adds what the pull zone in front of it needs:
 *
 * - `.next/alchemy-bunny-assets`: `public/` and `.next/static` (as
 *   `/_next/static`), uploaded to the storage zone;
 * - `.next/alchemy-bunny-middleware.mjs`: the pull zone's middleware
 *   module, which sets the cache policy of those files and of the pages
 *   the container renders. The pull zone routes each request itself.
 *
 * **`dev`** runs the real `next dev` CLI (see `./node.ts`).
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeBunnyOriginPolicySource } from "../core/BunnyServe.ts";
import * as FrameworkCore from "../core/index.ts";
import { make as makeNode, type NextjsNodeOptions } from "./node.ts";

const fail = (message: string) => (cause: unknown) =>
  new FrameworkCore.FrameworkError({ framework: "nextjs", message, cause });

/** The directory of files uploaded to the storage zone, under `.next`. */
export const ASSETS_DIRECTORY = "alchemy-bunny-assets";

/** The pull zone's middleware module, under `.next`. */
export const MIDDLEWARE_FILE_NAME = "alchemy-bunny-middleware.mjs";

/** Options for the Next.js bunny.net framework module. */
export interface NextjsBunnyOptions extends NextjsNodeOptions {}

/**
 * The framework-module contract `Bunny.Website.Nextjs` drives: `build` for
 * a container behind a pull zone, `dev` as `next dev`.
 */
export const make = Effect.fn(function* (options: NextjsBunnyOptions = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const node = yield* makeNode(options);
  /** Copy `from` into `to` when it exists. */
  const copyInto = (from: string, to: string) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(from))) return;
      yield* fs.makeDirectory(path.dirname(to), { recursive: true });
      yield* fs.copy(from, to, { overwrite: true });
    });
  return {
    dev: node.dev,
    build: (buildOptions?: FrameworkCore.FrameworkBuildOptions) =>
      Effect.gen(function* () {
        const built = yield* node.build(buildOptions);
        const root = built.distDirectory;
        const nextDir = path.join(root, ".next");
        // The storage zone serves `public/` at the root and the hashed
        // build files under `/_next/static`.
        const assets = path.join(nextDir, ASSETS_DIRECTORY);
        yield* Effect.gen(function* () {
          yield* fs.remove(assets, { recursive: true, force: true });
          yield* fs.makeDirectory(assets, { recursive: true });
          yield* copyInto(path.join(root, "public"), assets);
          yield* copyInto(path.join(nextDir, "static"), path.join(assets, "_next", "static"));
          yield* fs.writeFileString(
            path.join(nextDir, MIDDLEWARE_FILE_NAME),
            makeBunnyOriginPolicySource({ immutableDirectory: "_next/static" }),
          );
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError(fail("Failed to gather the files for bunny.net")),
        );
        return {
          distDirectory: root,
          clientDirectory: assets,
          serverModules: built.serverModules,
        };
      }),
  };
});

export default make;
