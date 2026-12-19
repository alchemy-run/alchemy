import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** bunny.net accepts at most 10 MB of script code. */
export const SCRIPT_MAX_BYTES = 10 * 1024 * 1024;

/** An Edge Script is one file; the bundle came out as several. */
export class ScriptBundleNotSingleFile extends Data.TaggedError("ScriptBundleNotSingleFile")<{
  readonly files: ReadonlyArray<string>;
}> {
  override get message() {
    return `An Edge Script is a single file, but the bundle has ${this.files.length}: ${this.files.join(", ")}`;
  }
}

/** The bundled script is larger than bunny.net accepts. */
export class ScriptTooLarge extends Data.TaggedError("ScriptTooLarge")<{
  readonly bytes: number;
  readonly maxBytes: number;
}> {
  override get message() {
    return `The bundled Edge Script is ${this.bytes} bytes; bunny.net accepts at most ${this.maxBytes}.`;
  }
}

/**
 * Node built-ins the Edge Scripting runtime (Deno 2.7 with Node 24
 * compatibility) refuses to load, probed 2026-12-19: a script that imports
 * one, even without calling it, fails to start ("disallowed module
 * reference") and answers every request with an empty 503. The bundle
 * replaces each with a stub, so the script loads and only a call fails.
 *
 * `@alchemy.run/frontend-frameworks`' `core/BunnyServe.ts` keeps the same
 * list for the esbuild pass of a framework's server build (that package
 * can't depend on this one): change both together.
 */
export const REFUSED_NODE_MODULES: ReadonlyArray<string> = [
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

const refusedModule = new RegExp(`^(?:node:)?(${REFUSED_NODE_MODULES.join("|")})$`);

/** What a refused module's stub answers without throwing, for code that asks while it loads. */
const STUB_VALUES: Record<string, string> = {
  tty: "{ isatty: () => false }",
  worker_threads: "{ isMainThread: true, parentPort: null, workerData: null, threadId: 0 }",
};

/**
 * A refused module as CommonJS marked `__esModule`, so a named, default or
 * namespace import all bind to the proxy: each member is a function that
 * throws when called, naming the module.
 */
const stubSource = (module: string) => `const known = ${STUB_VALUES[module] ?? "{}"};
module.exports = new Proxy(known, {
  get(target, key, proxy) {
    if (key === "__esModule") return true;
    if (key === "default") return proxy;
    if (typeof key !== "string" || key === "then") return undefined;
    if (key in target) return target[key];
    return function unavailable() {
      throw new Error("node:${module}." + key + " is not available on bunny.net Edge Scripting");
    };
  },
});
`;

/**
 * Node built-ins the runtime loads (probed 2026-12-19), each also under
 * `node:` and with its subpaths (`fs/promises`, `stream/web`). The list is
 * spelled out rather than read from the deploying runtime's
 * `builtinModules`: Bun counts `ws` and `undici` among its own.
 */
const loadedModule =
  /^(?:assert|async_hooks|buffer|console|crypto|diagnostics_channel|dns|domain|events|fs|http|http2|https|module|net|os|path|perf_hooks|process|punycode|querystring|readline|stream|string_decoder|timers|tls|url|util|zlib)(?:\/[a-z_/]+)?$/;

const STUB_PREFIX = "\0bunny-refused-module:";

/**
 * Resolution for the Edge Scripting runtime: a refused built-in becomes a
 * stub, and every other built-in gets the `node:` prefix Deno needs.
 */
const edgeScriptingModules = {
  name: "bunny-edge-scripting-modules",
  resolveId(id: string) {
    const refused = refusedModule.exec(id);
    if (refused) return `${STUB_PREFIX}${refused[1]}`;
    if (loadedModule.test(id)) return { id: `node:${id}`, external: true };
    return undefined;
  },
  load(id: string) {
    return id.startsWith(STUB_PREFIX) ? stubSource(id.slice(STUB_PREFIX.length)) : undefined;
  },
};

/**
 * Export conditions an Edge Script's imports resolve with. The runtime is
 * Deno with web APIs (`fetch`, `WebSocket`, Web Crypto) and most of Node's
 * built-ins, but no subprocesses, native add-ons or DOM, so a package's web
 * build is the one that runs:
 *
 * - `edge-light` and `worker` name exactly that kind of runtime;
 * - `browser` is the web build of packages that declare nothing narrower
 *   (the Cloudflare Worker bundler falls back to it for the same reason);
 * - `deno` is left out: it selects builds for a full Deno, such as
 *   `@libsql/client`'s native SQLite client, which imports `child_process`;
 * - `workerd` is left out: those builds import `cloudflare:*` modules;
 * - `node` is left out: with it `@libsql/isomorphic-ws` picks the `ws`
 *   package over the runtime's own `WebSocket`. A package with no web build
 *   still resolves to its Node one through `default`.
 *
 * Never `import` or `require` here: rolldown adds the one that applies (see
 * `NODE_CONDITION_NAMES` in `alchemy/Bundle/Bundle`).
 */
const CONDITION_NAMES = ["edge-light", "worker", "browser", "module", "default"];

/**
 * Modules the Edge Scripting runtime resolves itself, so they stay imports
 * in the bundle: Node built-ins it loads, bunny.net's own modules, the SDK
 * (with or without a pinned version) and URL, `npm:` and `jsr:` specifiers.
 */
const isRuntimeModule = (id: string) =>
  (/^(?:node:|bunny\.net:|https?:|npm:|jsr:)/.test(id) && !refusedModule.test(id)) ||
  id === "@bunny.net/edgescript-sdk" ||
  id.startsWith("@bunny.net/edgescript-sdk@") ||
  id.startsWith("@bunny.net/edgescript-sdk/");

/**
 * The entry of an async script. The runtime has no `export default { fetch }`
 * contract (it answers 508) and no `Deno.serve` (400): a script registers
 * its handler with the `Bunny.v1` global, which is all
 * `BunnySDK.net.http.serve` does there. So the entry imports the handler
 * file and registers its default export:
 *
 * - a function, or an object with `fetch`, is a standalone handler, called
 *   with the request and the environment;
 * - an object with `onClientRequest` / `onOriginRequest` / `onOriginResponse`
 *   / `onClientResponse` is a middleware, each hook called with the context
 *   and the environment;
 * - no default export: the file registered itself (`BunnySDK.net.http.serve`
 *   or `servePullZone`), and importing it was enough.
 */
const asyncEntry = (importPath: string) => `
import process from "node:process";
import * as script from ${JSON.stringify(importPath)};

declare const Bunny: any;

const handler: any = Reflect.get(script, "default");
const hooks = ["onClientRequest", "onOriginRequest", "onOriginResponse", "onClientResponse"];
const fetchHandler = typeof handler === "function" ? handler : handler?.fetch;

if (typeof fetchHandler === "function") {
  Bunny.v1.serve((request: Request) => fetchHandler.call(handler, request, process.env));
} else if (handler != null && hooks.some((hook) => typeof handler[hook] === "function")) {
  Bunny.v1.registerMiddlewares(
    Object.fromEntries(
      hooks.map((hook) => [
        hook,
        typeof handler[hook] === "function"
          ? [(context: unknown) => handler[hook](context, process.env)]
          : [],
      ]),
    ),
  );
}
`;

/**
 * The entry of an Effect-form script: a shim that imports only this
 * package's `Scripting/Bootstrap` and the user's `main`. The bootstrap registers the
 * handler with `Bunny.v1.serve` and builds the program on the first request.
 * The stack's name and stage are constants in the bundle rather than two of
 * the script's 128 variables.
 */
const effectEntry =
  (stack: { readonly name: string; readonly stage: string }) => (importPath: string) =>
    `
import { bootstrap } from "@alchemy.run/bunny/Scripting/Bootstrap";
import entrypoint from ${JSON.stringify(importPath)};

bootstrap(entrypoint, ${JSON.stringify({ name: stack.name, stage: stack.stage })});
`;

const buildSingleFile = Effect.fn(function* (
  main: string,
  entry: (importPath: string) => string,
  // An async script ships as written; an Effect one is tree-shaken with
  // Effect's pure annotations.
  pure: boolean,
) {
  const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;
  const realMain = yield* resolveMainPath(main);
  const cwd = yield* findCwdForBundle(realMain);
  const output = yield* Bundle.build(
    {
      input: realMain,
      cwd,
      // The runtime is Deno with Node compatibility: built-ins stay imports.
      platform: "node",
      external: (id) => isRuntimeModule(id),
      resolve: { conditionNames: CONDITION_NAMES },
      plugins: [edgeScriptingModules, virtualEntryPlugin(entry)],
    },
    {
      format: "esm",
      sourcemap: false,
      entryFileNames: "index.mjs",
      codeSplitting: false,
    },
    pure ? undefined : { pure: false },
  );
  if (output.files.length !== 1) {
    return yield* new ScriptBundleNotSingleFile({ files: output.files.map((file) => file.path) });
  }
  const content = output.files[0].content;
  const code = typeof content === "string" ? content : new TextDecoder().decode(content);
  const bytes = new TextEncoder().encode(code).byteLength;
  if (bytes > SCRIPT_MAX_BYTES) {
    return yield* new ScriptTooLarge({ bytes, maxBytes: SCRIPT_MAX_BYTES });
  }
  // The hash of exactly what is uploaded, so it compares with the code
  // bunny.net returns.
  return { code, hash: yield* sha256(code) };
});

/**
 * Bundle an async (non-Effect) handler file into the single ESM file an
 * Edge Script runs. The file is bundled as written, with no Effect runtime.
 */
export const bundleAsyncScript = (main: string) => buildSingleFile(main, asyncEntry, false);

/**
 * Bundle an Effect-form script (`main: import.meta.url`) into the single ESM
 * file an Edge Script runs: the program, the Effect runtime and the
 * bootstrap that serves its `fetch`. `Bundle.build` folds
 * `globalThis.__ALCHEMY_RUNTIME__` to `true` and `__ALCHEMY_GATEWAY__` to
 * `false`, so deploy-only code is dropped. There is no host-identity define:
 * bunny.net issues a script no identity token to exchange.
 */
export const bundleEffectScript = (
  main: string,
  stack: { readonly name: string; readonly stage: string },
) => buildSingleFile(main, effectEntry(stack), true);

/** Bundle a script in the form its props declare. */
export const bundleScript = (
  props: { readonly main: string; readonly isExternal?: boolean | undefined },
  stack: { readonly name: string; readonly stage: string },
) =>
  props.isExternal === true ? bundleAsyncScript(props.main) : bundleEffectScript(props.main, stack);
