// Alchemy modifications are licensed under Apache-2.0.
// This file includes third-party code; see /THIRD_PARTY_LICENSES.md.
/**
 * `cloudflare:workers` for code kit runs in Node — the dev server's SSR,
 * build-time analysis, prerendering, and the fallback render. Port of
 * `@sveltejs/adapter-cloudflare`'s `src/virtual-cloudflare-workers.js` and
 * the `cloudflare:workers` resolver in its `platform.js`.
 *
 * Since kit 3 the upstream adapter puts bindings on `cloudflare:workers`
 * (`import { env } from 'cloudflare:workers'`) rather than `platform.env`.
 * Node can't import that scheme, so the Vite plugin resolves it to a stub
 * module written to Vite's cache directory, marked external. After the
 * build, `restoreWorkersImports` rewrites the stub's import back to
 * `cloudflare:workers` in kit's server output, so the rolldown pass leaves
 * the real module to workerd.
 *
 * Differences from upstream:
 *
 * - The stub reads `env` from a registry keyed by the adapter instance (one
 *   stub file per adapter, key baked in), not from one process-wide global,
 *   so several SvelteKit dev servers in one process (alchemy's dev sidecar)
 *   each see their own bindings.
 * - The dev platform proxy opens lazily on the first SSR request (see
 *   `Adapter.ts`); `env` accessed before that throws a clear error.
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";
import type * as ViteModule from "vite";

/** The global registry the stub reads `env` from. */
export const WORKERS_REGISTRY_GLOBAL = "__alchemy_sveltekit_cloudflare_workers";

/** One dev server's `cloudflare:workers` state. `env` is unset until the proxy opens. */
export interface WorkersRegistryEntry {
  env?: Record<string, unknown> | undefined;
}

export const workersRegistry = (): Map<string, WorkersRegistryEntry> => {
  const global = globalThis as unknown as Record<string, Map<string, WorkersRegistryEntry>>;
  return (global[WORKERS_REGISTRY_GLOBAL] ??= new Map());
};

/** The stub module's source (`env`, `withEnv`, `exports`, `waitUntil`, `cache`, `tracing`). */
export const generateWorkersStubModule = (key: string): string =>
  /* js */ `
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();
const key = ${JSON.stringify(key)};

function current_env() {
  const entry = globalThis[${JSON.stringify(WORKERS_REGISTRY_GLOBAL)}]?.get(key);
  if (!entry) {
    throw new Error('Cannot access cloudflare:workers in a prerenderable route');
  }
  const env = als.getStore() ?? entry.env;
  if (!env) {
    throw new Error('cloudflare:workers is not available until the dev server handles its first request');
  }
  return env;
}

export const env = new Proxy(
  {},
  {
    get: (_, prop) => Reflect.get(current_env(), prop),
    set: (_, prop, value) => Reflect.set(current_env(), prop, value),
    has: (_, prop) => Reflect.has(current_env(), prop),
    ownKeys: () => Reflect.ownKeys(current_env()),
    deleteProperty: (_, prop) => Reflect.deleteProperty(current_env(), prop),
    defineProperty: (_, prop, attributes) => Reflect.defineProperty(current_env(), prop, attributes),
    getOwnPropertyDescriptor: (_, prop) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(current_env(), prop);
      // the proxy target is an empty object, so a reported property must be configurable
      return descriptor && { ...descriptor, configurable: true };
    },
  },
);

export function withEnv(new_env, fn) {
  current_env();
  return als.run(new_env, fn);
}

export function withEnvAndExports(new_env, _exports, fn) {
  current_env();
  return als.run(new_env, fn);
}

export const exports = new Proxy(
  {},
  {
    get() {
      throw new Error('exports is not available in dev mode');
    },
    has() {
      throw new Error('exports is not available in dev mode');
    },
  },
);

export function waitUntil() {}

export const cache = {
  purge: () => Promise.resolve({ success: true, errors: [] }),
  invalidate: () => Promise.resolve({ success: true, errors: [] }),
};

class Span {
  get isTraced() {
    return false;
  }
  setAttribute() {
    return this;
  }
  setAttributes() {
    return this;
  }
  setStatus() {
    return this;
  }
  updateName() {
    return this;
  }
  addLink() {
    return this;
  }
  addLinks() {
    return this;
  }
  end() {}
  recordException() {}
  spanContext() {
    return { traceId: '', spanId: '', traceFlags: 0 };
  }
}

export const tracing = {
  enterSpan: (_, callback, ...args) => callback(new Span(), ...args),
  startActiveSpan: (_, callback, ...args) => callback(new Span(), ...args),
  startSpan: () => new Span(),
  getActiveSpan() {},
  Span,
  withActiveSpan: (_, callback, ...args) => callback(...args),
};
`.trimStart();

export interface WorkersModulePlugin {
  readonly plugin: ViteModule.Plugin;
  /** The stub's import id, set once Vite resolves its config. */
  readonly stubId: () => string | undefined;
  /** Remove the stub file. */
  readonly remove: () => void;
}

/**
 * The Vite plugin resolving `cloudflare:workers` to the stub for `key`. The
 * stub is written under Vite's `cacheDir` when the config resolves.
 */
export const makeWorkersModulePlugin = (key: string): WorkersModulePlugin => {
  let file: string | undefined;
  let stubId: string | undefined;
  return {
    stubId: () => stubId,
    remove: () => {
      if (file !== undefined) NodeFs.rmSync(file, { force: true });
    },
    plugin: {
      name: "alchemy-sveltekit-cloudflare-workers",
      enforce: "pre",
      configResolved(config) {
        // dev and build resolve the same config more than once; same file
        file = NodePath.join(config.cacheDir, "alchemy-sveltekit", `cloudflare-workers-${key}.js`);
        NodeFs.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFs.writeFileSync(file, generateWorkersStubModule(key));
        stubId = pathToFileURL(file).href;
      },
      resolveId(source) {
        if (source !== "cloudflare:workers" || stubId === undefined) return undefined;
        return { id: stubId, external: true };
      },
    },
  };
};

/**
 * Rewrite imports of the stub back to `cloudflare:workers` in every `.js`
 * file under `directory`. The padding goes outside the string literal so
 * source-map columns stay valid.
 */
export const restoreWorkersImports = (directory: string, stubId: string): void => {
  if (!NodeFs.existsSync(directory)) return;
  const padding = " ".repeat(Math.max(0, stubId.length - "cloudflare:workers".length));
  for (const file of NodeFs.readdirSync(directory, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".js")) continue;
    const path = NodePath.join(directory, file);
    const contents = NodeFs.readFileSync(path, "utf8");
    if (!contents.includes(stubId)) continue;
    let restored = contents;
    for (const quote of ['"', "'"]) {
      restored = restored.replaceAll(
        `${quote}${stubId}${quote}`,
        `${quote}cloudflare:workers${quote}${padding}`,
      );
    }
    NodeFs.writeFileSync(path, restored);
  }
};
