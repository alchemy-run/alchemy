import { builtinModules, createRequire } from "node:module";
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

/**
 * Node built-ins the Edge Scripting runtime (Deno 2.7 with Node 24
 * compatibility) refuses to load, probed 2026-12-19. A static import of
 * one fails the whole script ("disallowed module reference") and every
 * request answers 503, even when nothing calls it: Astro's server bundle
 * imports `node:child_process` that way.
 *
 * `@alchemy.run/bunny`'s `Scripting/ScriptBundle.ts` keeps the same list
 * (`REFUSED_NODE_MODULES`) for the scripts it bundles; this package can't
 * depend on that one: change both together.
 */
const REFUSED_MODULES = [
  "child_process",
  "cluster",
  "constants",
  "dgram",
  "inspector",
  "repl",
  "sqlite",
  "sys",
  "test",
  "trace_events",
  "tty",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
];

/** What a refused module's stub answers without throwing, for code that asks while it loads. */
const STUB_VALUES: Record<string, string> = {
  tty: "{ isatty: () => false }",
  worker_threads: "{ isMainThread: true, parentPort: null, workerData: null, threadId: 0 }",
};

/**
 * A refused module as CommonJS, so any named import binds: each member is a
 * function that throws when called, naming the module.
 */
const stubSource = (module: string) => `const known = ${STUB_VALUES[module] ?? "{}"};
module.exports = new Proxy(known, {
  get(target, key) {
    if (typeof key !== "string" || key === "then" || key === "__esModule") return undefined;
    if (key in target) return target[key];
    return function unavailable() {
      throw new Error("node:${module}." + key + " is not available on bunny.net Edge Scripting");
    };
  },
});
`;

/**
 * esbuild plugin for the Edge Scripting runtime: refused built-ins become
 * stubs, the other built-ins get the `node:` prefix the runtime resolves,
 * and `srvx/node` resolves from this package rather than the project.
 */
const edgeScriptingModules: import("esbuild").Plugin = {
  name: "bunny-edge-scripting-modules",
  setup(build) {
    const refused = new RegExp(`^(?:node:)?(${REFUSED_MODULES.join("|")})$`);
    build.onResolve({ filter: refused }, (args) => ({
      path: args.path.replace(/^node:/, ""),
      namespace: "bunny-refused-module",
    }));
    build.onLoad({ filter: /.*/, namespace: "bunny-refused-module" }, (args) => ({
      contents: stubSource(args.path),
      loader: "js",
    }));
    build.onResolve({ filter: /^[a-z_]+(?:\/[a-z_]+)?$/ }, (args) =>
      builtinModules.includes(args.path)
        ? { path: `node:${args.path}`, external: true }
        : undefined,
    );
    build.onResolve({ filter: /^srvx\/node$/ }, () => ({
      path: createRequire(import.meta.url).resolve("srvx/node"),
    }));
  },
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

/**
 * Copy every `name.html` of the client directory to `name/index.html`. A
 * storage zone serves a directory's `index.html` at `/name` and `/name/`
 * but never `name.html` at `/name`, which is where SvelteKit and Effect UI
 * write a prerendered `/name` (`htmlHandling: "drop-trailing-slash"`).
 */
export const mirrorHtmlPages = Effect.fn(function* (clientDirectory: string | undefined) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (clientDirectory === undefined || !(yield* fs.exists(clientDirectory))) return;
  const files = yield* fs.readDirectory(clientDirectory, { recursive: true });
  for (const file of files) {
    const base = path.basename(file);
    if (!base.endsWith(".html") || base === "index.html") continue;
    const source = path.join(clientDirectory, file);
    if ((yield* fs.stat(source)).type !== "File") continue;
    const directory = source.slice(0, -".html".length);
    const index = path.join(directory, "index.html");
    if (yield* fs.exists(index)) continue;
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.copyFile(source, index);
  }
});

/** Replace a Node target's listening wrapper with the Edge Scripting middleware entry, keeping its framework build. */
export const finishBunnyOutput = (output: BuildOutput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entry = output.serverModules?.[0];
    if (entry?.name.endsWith(BUNNY_SERVE_ENTRY_FILE_NAME)) return output;
    if (output.nodeServe?.htmlHandling === "drop-trailing-slash") {
      yield* mirrorHtmlPages(output.clientDirectory);
    }
    if (!output.distDirectory || !entry || !output.nodeServe) {
      return yield* new DeployTargetError({
        platform: "bunny",
        message: "The framework did not provide a portable Node handler description for bunny.net.",
      });
    }
    const name = path.join(path.dirname(entry.name), BUNNY_SERVE_ENTRY_FILE_NAME);
    const manifest = yield* manifestOf(output.clientDirectory);
    const entrySource = makeBunnyServeEntrySource(output.nodeServe, manifest);
    // One self-contained file: an Edge Script is a single module, and its
    // runtime refuses some of Node's built-ins outright.
    const bundle = yield* Effect.tryPromise(() =>
      import("esbuild").then((esbuild) =>
        esbuild.build({
          stdin: {
            contents: entrySource,
            resolveDir: path.join(output.distDirectory!, path.dirname(name)),
            sourcefile: BUNNY_SERVE_ENTRY_FILE_NAME,
            loader: "js",
          },
          bundle: true,
          platform: "node",
          target: "esnext",
          format: "esm",
          write: false,
          logLevel: "silent",
          plugins: [edgeScriptingModules],
        }),
      ),
    );
    const source = bundle.outputFiles[0]!.text;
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
 * Fill in the content-hashed directory of a framework whose Node target
 * names none (Nitro's `_nuxt` and `_build`, Vite's `assets`).
 */
const withImmutableDirectory = (output: BuildOutput, directory: string | undefined): BuildOutput =>
  directory === undefined || output.nodeServe === undefined
    ? output
    : {
        ...output,
        nodeServe: {
          ...output.nodeServe,
          immutableDirectory: output.nodeServe.immutableDirectory ?? directory,
        },
      };

/**
 * Reuse a framework's Node target (its build and configuration hooks) and
 * emit an Edge Scripting middleware entry instead of a listening server. A
 * framework's `bunny.ts` is `makeBunnyTarget(makeNodeTarget(config))`, with
 * `{ immutableDirectory }` when the Node target does not say which client
 * directory holds the content-hashed files.
 */
export const makeBunnyTarget = <T extends DeployTarget>(
  node: T,
  defaults: { readonly immutableDirectory?: string | undefined } = {},
): T => {
  const finish = (output: BuildOutput) =>
    finishBunnyOutput(withImmutableDirectory(output, defaults.immutableDirectory));
  return {
    ...node,
    platform: "bunny",
    ...(node.build
      ? {
          build: (context) => node.build!(context).pipe(Effect.flatMap(finish)),
        }
      : {}),
    ...(node.finish
      ? {
          finish: (output, context) => node.finish!(output, context).pipe(Effect.flatMap(finish)),
        }
      : {}),
  };
};

/**
 * The middleware module of a pull zone whose pages are rendered by a server
 * in a container. The pull zone itself routes each request: its origin is
 * the storage zone, and an edge rule sends every path that is not a stored
 * file to the container, so this module renders nothing and imports
 * nothing. It only sets what the edge and browsers keep:
 *
 * - a stored file (the origin request's URL names the storage host) gets
 *   the same policy as in {@link makeBunnyServeEntrySource}: immutable
 *   under the content-hashed directory, revalidated elsewhere;
 * - a rendered response keeps its own `Cache-Control`, and one without is
 *   marked uncacheable: the edge keeps such a response for 30 days
 *   otherwise (measured 2026-12-19 on a route handler's JSON).
 */
export const makeBunnyOriginPolicySource = (
  options: { readonly immutableDirectory?: string | undefined } = {},
): string => {
  const immutable = (options.immutableDirectory ?? "").replace(/^\/+|\/+$/g, "");
  return `const IMMUTABLE = ${JSON.stringify(immutable === "" ? "" : `/${immutable}/`)};
export default {
  async onOriginResponse({ request, response }) {
    const url = new URL(request.url);
    if (url.hostname.endsWith("storage.bunnycdn.com")) {
      if (response.ok) response.headers.set("cache-control", IMMUTABLE !== "" && url.pathname.startsWith(IMMUTABLE) ? "public, max-age=31536000, immutable" : "public, max-age=0, s-maxage=31536000, must-revalidate");
    } else if (!response.headers.has("cache-control")) {
      response.headers.set("cache-control", "private, no-cache, no-store, max-age=0, must-revalidate");
    }
    return response;
  },
};
`;
};
