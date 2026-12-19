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
 * Modules the Edge Scripting runtime resolves itself, so they stay imports
 * in the bundle: Node built-ins, bunny.net's own modules, the SDK (with or
 * without a pinned version) and URL, `npm:` and `jsr:` specifiers.
 */
const isRuntimeModule = (id: string) =>
  /^(?:node:|bunny\.net:|https?:|npm:|jsr:)/.test(id) ||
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

// EXTENSION POINT (Effect form): the `Platform`-based class form adds a
// second entry here, e.g. `bundleEffectScript`, with a bootstrap that builds
// the program's layers once and serves its `fetch` through `Bunny.v1.serve`.
// It reuses `buildSingleFile` below; nothing else in this module changes.

const buildSingleFile = Effect.fn(function* (main: string, entry: (importPath: string) => string) {
  const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;
  const realMain = yield* resolveMainPath(main);
  const cwd = yield* findCwdForBundle(realMain);
  const output = yield* Bundle.build(
    {
      input: realMain,
      cwd,
      // The runtime is Deno with Node compatibility.
      platform: "node",
      external: (id) => isRuntimeModule(id),
      resolve: { conditionNames: ["deno", "worker", "import", "module", "default"] },
      plugins: [virtualEntryPlugin(entry)],
    },
    {
      format: "esm",
      sourcemap: false,
      entryFileNames: "index.mjs",
      codeSplitting: false,
    },
    // An async script ships as written: no Effect pure-annotation pass.
    { pure: false },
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
export const bundleAsyncScript = (main: string) => buildSingleFile(main, asyncEntry);
