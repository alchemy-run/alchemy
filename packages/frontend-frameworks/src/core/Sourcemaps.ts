/**
 * Source maps for a target's finishing pass.
 *
 * A framework's own Vite build writes its server output (and its maps) to
 * disk, and a deploy target then re-bundles that output with rolldown for
 * the runtime. For a stack frame in the deployed bundle to resolve to the
 * project's `src/`, the second bundle's map must be chained through the
 * maps the first build wrote.
 */
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "rolldown";

/**
 * Source maps for the deployed server bundle:
 *
 * - `"hidden"` writes `.map` files beside the bundle without a
 *   `//# sourceMappingURL` comment (tools that are given the maps, such as
 *   an error tracker or Cloudflare's Workers Logs, still use them).
 * - `true` writes them with the comment, so Node's `--enable-source-maps`
 *   and debuggers find them.
 * - `false` writes none.
 */
export type ServerSourcemap = boolean | "hidden";

const SOURCE_MAPPING_URL = /\n?\/\/# sourceMappingURL=([^\s'"]+)\s*$/;

/**
 * A rolldown plugin that loads each on-disk JavaScript module together with
 * the source map its trailing `//# sourceMappingURL=<file>` comment links
 * to, so the bundle's own map is chained through it and resolves to the
 * original sources. Rolldown does not follow those comments itself.
 * Dependencies under `node_modules`, and modules without a linked map file
 * (none, inline `data:`, or remote), load as usual.
 */
export const chainInputSourcemaps = (): Plugin => ({
  name: "alchemy:chain-input-sourcemaps",
  load: {
    filter: { id: { include: /\.(m?js|cjs)$/, exclude: /[\\/]node_modules[\\/]/ } },
    async handler(id) {
      if (!NodePath.isAbsolute(id)) return null;
      const code = await this.fs.readFile(id, { encoding: "utf8" }).catch(() => undefined);
      const match = code === undefined ? null : SOURCE_MAPPING_URL.exec(code);
      if (code === undefined || match === null) return null;
      const url = match[1]!;
      if (url.startsWith("data:") || /^[a-z]+:\/\//i.test(url)) return null;
      const file = url.startsWith("file:")
        ? fileURLToPath(url)
        : NodePath.resolve(NodePath.dirname(id), decodeURIComponent(url));
      const map = await this.fs.readFile(file, { encoding: "utf8" }).catch(() => undefined);
      if (map === undefined) return null;
      return { code: code.slice(0, match.index), map };
    },
  },
});

/**
 * The rolldown input plugins and output `sourcemap` value for a finishing
 * pass that writes `sourcemap` maps.
 */
export const finishSourcemapOptions = (sourcemap: ServerSourcemap | undefined) => {
  const value = sourcemap ?? false;
  return {
    plugins: value === false ? [] : [chainInputSourcemaps()],
    sourcemap: value,
  } as const;
};
