import { createRequire } from "node:module";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { toOutputFile, type BuildOutput } from "./BuildOutput.ts";
import { DeployTargetError, type DeployTarget } from "./DeployTarget.ts";
import { pinNodeServeModule, type NodeServeEntryOptions } from "./NodeServe.ts";

/**
 * Middleware entry emitted for bunny.net Edge Scripting (`Bunny.Website.*`
 * server builds). `Bunny.Scripting.EdgeScript` bundles it into the one file
 * a script is; no socket is opened.
 */
export const BUNNY_SERVE_ENTRY_FILE_NAME = "serve-bunny.mjs";

/**
 * The top level of a build's client directory: what the pull zone's storage
 * zone holds. A request under one of these goes to storage; every other
 * request is rendered.
 */
export interface BunnyAssetManifest {
  /** Top-level directories, as `/name/`. */
  readonly directories: readonly string[];
  /** Top-level files, as `/name`; `/` stands for a top-level `index.html`. */
  readonly files: readonly string[];
}

/**
 * Generate the middleware module of a bunny.net pull zone whose origin is
 * the storage zone holding the build's client directory. Its default export
 * is the hook object `Bunny.Scripting.EdgeScript` registers:
 *
 * - `onOriginRequest` answers every request that is not for a stored file
 *   with the framework handler, so storage is never asked for a page;
 * - `onOriginResponse` renders a path storage has no file for (a dynamic
 *   route beside prerendered ones), and sets the cache policy of stored
 *   files: content-hashed ones are immutable, the rest are revalidated by
 *   browsers and kept at the edge until the deploy purges them.
 *
 * The origin request's URL names the storage host; bunny.net passes the
 * viewer's host in `cdn-host`, and the URL is rewritten to it so absolute
 * URLs the framework builds point at the site. A rendered response without
 * `Cache-Control` is marked uncacheable: the edge caches such a response
 * for 30 days otherwise.
 */
export const makeBunnyServeEntrySource = (
  options: NodeServeEntryOptions,
  manifest: BunnyAssetManifest,
): string => {
  const handler = options.handler;
  const immutable = (options.immutableDirectory ?? "").replace(/^\/+|\/+$/g, "");
  return `${handler?.kind === "node" ? 'import { toFetchHandler } from "srvx/node";' : ""}
${handler?.imports ?? ""}
const handle = ${handler === undefined ? "undefined" : handler.kind === "node" ? `toFetchHandler((request, response) => { Promise.resolve((${handler.expr})(request, response)).catch(error => response.destroy(error)); })` : handler.expr};
const DIRECTORIES = ${JSON.stringify(manifest.directories)};
const FILES = ${JSON.stringify(manifest.files)};
const IMMUTABLE = ${JSON.stringify(immutable === "" ? "" : `/${immutable}/`)};
const pathOf = (request) => {
  const { pathname } = new URL(request.url);
  try { return decodeURIComponent(pathname); } catch { return pathname; }
};
const isAsset = (pathname) => FILES.includes(pathname) || DIRECTORIES.some((directory) => pathname.startsWith(directory) || pathname + "/" === directory);
const isRead = (request) => request.method === "GET" || request.method === "HEAD";
const viewer = (request) => {
  const host = request.headers.get("cdn-host");
  if (!host || !/^[a-zA-Z0-9.\\-]+(?::[0-9]+)?$/.test(host)) return request;
  const url = new URL(request.url);
  url.protocol = "https:";
  url.port = "";
  url.host = host;
  return new Request(url, request);
};
const render = async (request) => {
  try {
    const response = await handle(viewer(request));
    const headers = new Headers(response.headers);
    if (!headers.has("cache-control")) headers.set("cache-control", "private, no-cache, no-store, max-age=0, must-revalidate");
    if (request.method === "HEAD" && response.body !== null) await response.body.cancel();
    return new Response(request.method === "HEAD" ? null : response.body, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error("Bunny website request failed", error);
    return new Response("Internal Server Error", { status: 500, headers: { "cache-control": "no-store" } });
  }
};
export default {
  async onOriginRequest({ request }) {
    if (handle === undefined || (isRead(request) && isAsset(pathOf(request)))) return request;
    return render(request);
  },
  async onOriginResponse({ request, response }) {
    if (response.status === 404 && handle !== undefined && isRead(request)) return render(request);
    if (response.ok) {
      response.headers.set("cache-control", IMMUTABLE !== "" && pathOf(request).startsWith(IMMUTABLE) ? "public, max-age=31536000, immutable" : "public, max-age=0, s-maxage=31536000, must-revalidate");
    }
    return response;
  },
};
`;
};

/** List the top level of the client directory (see {@link BunnyAssetManifest}). */
const manifestOf = Effect.fn(function* (clientDirectory: string | undefined) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directories: string[] = [];
  const files: string[] = [];
  if (clientDirectory === undefined || !(yield* fs.exists(clientDirectory))) {
    return { directories, files } satisfies BunnyAssetManifest;
  }
  const names = yield* fs.readDirectory(clientDirectory);
  for (const name of [...names].sort()) {
    const stat = yield* fs.stat(path.join(clientDirectory, name));
    if (stat.type === "Directory") directories.push(`/${name}/`);
    else if (stat.type === "File") {
      files.push(`/${name}`);
      if (name === "index.html") files.push("/");
    }
  }
  return { directories, files } satisfies BunnyAssetManifest;
});

/** Replace a Node target's listening wrapper with the Edge Scripting middleware entry, keeping its framework build. */
export const finishBunnyOutput = (output: BuildOutput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entry = output.serverModules?.[0];
    if (entry?.name.endsWith(BUNNY_SERVE_ENTRY_FILE_NAME)) return output;
    if (!output.distDirectory || !entry || !output.nodeServe) {
      return yield* new DeployTargetError({
        platform: "bunny",
        message: "The framework did not provide a portable Node handler description for bunny.net.",
      });
    }
    const name = path.join(path.dirname(entry.name), BUNNY_SERVE_ENTRY_FILE_NAME);
    const manifest = yield* manifestOf(output.clientDirectory);
    let source = makeBunnyServeEntrySource(output.nodeServe, manifest);
    if (output.nodeServe.handler?.kind === "node") {
      const adapter = yield* Effect.try(() => createRequire(import.meta.url).resolve("srvx/node"));
      const bundle = yield* Effect.tryPromise(() =>
        import("esbuild").then((esbuild) =>
          esbuild.build({
            entryPoints: [adapter],
            bundle: true,
            platform: "node",
            target: "node22",
            format: "esm",
            write: false,
          }),
        ),
      );
      const adapterPath = path.join(
        output.distDirectory,
        path.dirname(name),
        "bunny-node-adapter.mjs",
      );
      yield* fs.writeFile(adapterPath, bundle.outputFiles[0]!.contents);
      source = source.replace('from "srvx/node"', 'from "./bunny-node-adapter.mjs"');
    }
    yield* fs.writeFileString(path.join(output.distDirectory, name), source);
    const module = yield* toOutputFile(name, source);
    const result = pinNodeServeModule(
      {
        ...output,
        serverModules: output.serverModules?.filter((item) => item.name !== entry.name),
      },
      module,
    );
    yield* fs.remove(path.join(output.distDirectory, entry.name), {
      force: true,
    });
    return result;
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof DeployTargetError
        ? cause
        : new DeployTargetError({
            platform: "bunny",
            message: "Failed to emit the bunny.net Edge Scripting entry.",
            cause,
          }),
    ),
  );

/**
 * Reuse a framework's Node target (its build and configuration hooks) and
 * emit an Edge Scripting middleware entry instead of a listening server. A
 * framework's `bunny.ts` is `makeBunnyTarget(makeNodeTarget(config))`.
 */
export const makeBunnyTarget = <T extends DeployTarget>(node: T): T => ({
  ...node,
  platform: "bunny",
  ...(node.build
    ? {
        build: (context) => node.build!(context).pipe(Effect.flatMap(finishBunnyOutput)),
      }
    : {}),
  ...(node.finish
    ? {
        finish: (output, context) =>
          node.finish!(output, context).pipe(Effect.flatMap(finishBunnyOutput)),
      }
    : {}),
});
