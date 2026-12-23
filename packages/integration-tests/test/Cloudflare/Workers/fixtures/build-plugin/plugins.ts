import { readFile } from "node:fs/promises";
import type * as rolldown from "rolldown";

// Plugins shaped like the ones users bring from packages: factories that
// return object-form hooks (`{ order, filter, handler }`) with RegExp
// filters, async handlers, and state captured in their closures.

/** Imports `.graphql` files as strings, read from disk. */
export const graphql = (): rolldown.Plugin => ({
  name: "graphql",
  load: {
    order: "pre",
    filter: { id: /\.graphql$/ },
    handler: async (id) => {
      const text = await readFile(id, "utf8");
      return { code: `export default ${JSON.stringify(text.trim())};`, moduleType: "js" };
    },
  },
});

/**
 * Swaps app modules for Worker-specific versions: an import of
 * `./platform.ts` resolves to `./platform.worker.ts`.
 */
export const swap = (from: string, to: string): rolldown.Plugin => ({
  name: "swap",
  resolveId: {
    order: "pre",
    filter: { id: new RegExp(`${from.replaceAll(".", "\\.")}$`) },
    async handler(source, importer, options) {
      const resolved = await this.resolve(source.replace(from, to), importer, {
        ...options,
        skipSelf: true,
      });
      return resolved?.id;
    },
  },
});

/** How many builds every `buildInfo` plugin has started, in this process. */
export const builds = { started: 0 };

/** Replaces `__BUILD_INFO__` with a value only known when the plugin is made. */
export const buildInfo = (info: string, id?: RegExp): rolldown.Plugin => ({
  name: "build-info",
  buildStart: () => {
    builds.started++;
  },
  transform: {
    filter: { id, code: "__BUILD_INFO__" },
    handler: (code) => code.replaceAll("__BUILD_INFO__", JSON.stringify(info)),
  },
});
