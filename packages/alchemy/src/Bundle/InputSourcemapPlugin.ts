import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";
import type * as rolldown from "rolldown";

const SOURCE_MAPPING_URL = /\n?\/\/# sourceMappingURL=([^\s'"]+)\s*$/;

/**
 * Rolldown plugin that loads each on-disk JavaScript module together with
 * the source map its trailing `//# sourceMappingURL=<file>` comment links
 * to, so the bundle's own map is chained through it and resolves to the
 * original sources. Rolldown does not follow those comments itself.
 *
 * Use it when the entry is the output of an earlier build that wrote maps
 * (a framework's server build): without it, the bundle's map stops at that
 * build's output. Dependencies under `node_modules`, and modules without a
 * linked map file (none, inline `data:`, or remote), load as usual.
 *
 * `@alchemy.run/frontend-frameworks` carries the same plugin for its
 * targets' finishing passes (`core/Sourcemaps.ts`).
 */
export const inputSourcemapPlugin = (): rolldown.Plugin => ({
  name: "alchemy:input-sourcemaps",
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
