/**
 * `@alchemy.run/frontend-frameworks/vinext/bunny` — vinext on bunny.net Edge
 * Scripting (`Bunny.Website.Vinext`).
 *
 * The build is vinext's Vite build in Node (no Cloudflare Vite plugin) with
 * React bundled into the server, as on Azure: an Edge Script ships no
 * `node_modules`. The finishing pass wraps the App Router fetch handler
 * (`dist/server/index.js`) in a pull zone's middleware hooks
 * (`dist/server/serve-bunny.mjs`) and bundles it into the one file an Edge
 * Script is. The pull zone serves `dist/client` from its storage zone.
 *
 * App Router only — Pages Router has no single fetch handler to wrap. The
 * data cache is vinext's Redis adapter: in-process memory unless the script
 * has `REDIS_URL`.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import { runBuildChild } from "../core/BuildChild.ts";
import { finishBunnyOutput } from "../core/BunnyServe.ts";
import * as FrameworkCore from "../core/index.ts";
import { DeployTargetError, makeDeployTarget, type DeployTarget } from "../core/index.ts";
import { NODE_BUNDLE_CONDITIONS, NODE_SERVE_ENTRY_FILE_NAME } from "../core/NodeServe.ts";
import { bundleReactPlugin } from "./azure.ts";
import {
  awaitVinextDevReady,
  collectVinextDist,
  failFramework,
  pickEphemeralPort,
  pinServeModule,
  resolveVinextCli,
  runVinextBuild,
  spawnVinextDev,
  VINEXT_APP_FETCH_HANDLER_SOURCE,
  VINEXT_RSC_ENTRY,
} from "./cli.ts";

const failTarget = (message: string, cause?: unknown) =>
  new DeployTargetError({ platform: "bunny", message, cause });

export interface VinextBunnyTargetConfig {
  readonly root?: string | undefined;
}

export interface VinextBunnyTarget extends DeployTarget<VinextBunnyTargetConfig> {}

export interface VinextBunnyBuildChildConfig {
  readonly rootDir: string;
  readonly config: VinextBunnyTargetConfig;
}

/**
 * Evaluated before vinext's modules. vinext keeps the `fetch` it finds
 * while loading and, on the first render, replaces `globalThis.fetch` with
 * a caching one that calls it. The Edge Scripting runtime installs its own
 * `fetch` after the script has loaded, and a pull zone's request to its
 * origin goes through that global: once vinext's replacement calls the
 * load-time `fetch` instead, the storage zone answers 403 for every stored
 * file (measured 2026-12-19; the edge keeps each 403 for a minute). So
 * vinext is handed a `fetch` that forwards to the runtime's current one.
 */
const FETCH_PRELUDE = `const state = { runtime: globalThis.fetch };
globalThis.__alchemyVinextFetch = state;
globalThis[Symbol.for("vinext.fetchCache.originalFetch")] = (input, init) => state.runtime(input, init);`;

/**
 * The App Router handler as an Edge Script runs it: it records the
 * runtime's `fetch` until vinext replaces the global (see
 * {@link FETCH_PRELUDE}), and resolves vinext's public-file marker.
 *
 * vinext answers a request for a public file with an empty response marked
 * "serve this file" for its host to resolve. Here the pull zone serves
 * stored files before the script runs, so a marked response means the
 * storage zone has no such file: a 404.
 */
const BUNNY_FETCH_HANDLER_SOURCE = `import "data:text/javascript,${encodeURIComponent(FETCH_PRELUDE)}";
${VINEXT_APP_FETCH_HANDLER_SOURCE}
const fetchState = globalThis.__alchemyVinextFetch;
const FETCH_PATCHED = Symbol.for("vinext.fetchCache.patchInstalled");
const STATIC_FILE_SIGNAL = Symbol.for("vinext.static-file-signal");
const bunnyHandler = async (request) => {
  if (globalThis[FETCH_PATCHED] !== true) fetchState.runtime = globalThis.fetch;
  const response = await fetchHandler(request);
  if (typeof Reflect.get(response, STATIC_FILE_SIGNAL) !== "string") return response;
  return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
};`;

export const buildInChild = (config: VinextBunnyBuildChildConfig) =>
  Effect.gen(function* () {
    const root = config.rootDir;
    yield* runVinextBuild({ root, cache: "redis", plugins: [bundleReactPlugin()] });
    const dist = yield* collectVinextDist(root);
    if (!dist.hasRsc) {
      return yield* failFramework(
        `The vinext bunny.net target requires an App Router build (${VINEXT_RSC_ENTRY}). Pages Router has no single fetch handler to run on an Edge Script.`,
      )(undefined);
    }
    // A placeholder beside the RSC entry: the finishing pass replaces it
    // with the bundled middleware module.
    const output = yield* pinServeModule(dist, `server/${NODE_SERVE_ENTRY_FILE_NAME}`, "");
    return yield* finishBunnyOutput({
      ...output,
      nodeServe: {
        handler: { kind: "fetch", imports: BUNNY_FETCH_HANDLER_SOURCE, expr: "bunnyHandler" },
        // Hashed client files live under `/_next/static/`; the rest of
        // `/_next/` (`/_next/image`) renders.
        immutableDirectory: "_next/static",
      },
    }).pipe(Effect.mapError((error) => failFramework(error.message)(error.cause)));
  });

/** Create the Edge Scripting {@link VinextBunnyTarget}. See the module doc. */
export const makeBunnyTarget = (config: VinextBunnyTargetConfig = {}): VinextBunnyTarget => ({
  ...makeDeployTarget({
    platform: "bunny",
    config,
    bundle: { conditions: [...NODE_BUNDLE_CONDITIONS] },
  }),
  build: (context) =>
    runBuildChild({
      runtime: "node",
      module: import.meta.url,
      rootDir: context.root,
      env: context.env,
      framework: "vinext",
      config: { rootDir: context.root, config } satisfies VinextBunnyBuildChildConfig,
    }).pipe(Effect.mapError((error) => failTarget(error.message, error.cause))),
});

export const target = makeBunnyTarget;

export default makeBunnyTarget;

export interface VinextBunnyOptions {
  readonly root?: string | undefined;
  /** This module IS the bunny.net target: accepted and ignored. */
  readonly target?: string | undefined;
}

export interface VinextBunnyService {
  readonly build: (options?: FrameworkCore.FrameworkBuildOptions) => Effect.Effect<
    {
      readonly distDirectory: string;
      readonly clientDirectory: string | undefined;
      readonly serverModules: Array<{ readonly name: string }>;
    },
    FrameworkCore.FrameworkError
  >;
  readonly dev: (
    options?: FrameworkCore.FrameworkDevOptions,
  ) => Effect.Effect<FrameworkCore.FrameworkDevServer, FrameworkCore.FrameworkError, Scope.Scope>;
}

/** Build the vinext-on-bunny.net framework service: the target's build, and `vinext dev`. */
export const make: (
  options?: VinextBunnyOptions,
) => Effect.Effect<VinextBunnyService, never, FileSystem.FileSystem | Path.Path> =
  Effect.fnUntraced(function* (options?: VinextBunnyOptions) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolveRoot = (override: string | undefined) =>
      Effect.sync(() => path.resolve(override ?? options?.root ?? process.cwd()));

    const build: VinextBunnyService["build"] = Effect.fn(function* (
      buildOptions?: FrameworkCore.FrameworkBuildOptions,
    ) {
      const root = yield* resolveRoot(buildOptions?.root);
      const output = yield* makeBunnyTarget({ root }).build!({
        root,
        framework: "vinext",
        env: buildOptions?.env,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError((error) => failFramework(error.message)(error.cause)),
      );
      return {
        distDirectory: output.distDirectory ?? path.join(root, "dist"),
        clientDirectory: output.clientDirectory,
        serverModules: (output.serverModules ?? []).map((module_) => ({ name: module_.name })),
      };
    });

    const dev: VinextBunnyService["dev"] = Effect.fn(function* (
      devOptions?: FrameworkCore.FrameworkDevOptions,
    ) {
      const root = yield* resolveRoot(devOptions?.root);
      const port = devOptions?.port ?? (yield* pickEphemeralPort);
      const cli = yield* resolveVinextCli(root);
      const host = devOptions?.host ?? "127.0.0.1";
      const child = yield* spawnVinextDev({ root, cli, port, host });
      const url = `http://${host}:${port}`;
      yield* awaitVinextDevReady({ url, child });
      return { url };
    });

    return { build, dev };
  });
