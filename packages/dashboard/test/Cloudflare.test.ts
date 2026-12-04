import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { dashboardWorkerProps } from "../src/Cloudflare.ts";

describe("dashboardWorkerProps", () => {
  it("serves the built UI, runs the Worker first for /api/*, and keeps no invocation logs", () => {
    expect(path.resolve(dashboardWorkerProps.assets.directory)).toBe(
      fileURLToPath(new URL("../lib/ui", import.meta.url)).replace(/\/$/, ""),
    );
    expect(dashboardWorkerProps.assets).toMatchObject({
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    });
    expect(dashboardWorkerProps.observability.logs.invocationLogs).toBe(false);
  });
});

describe("the modules that the Worker bundles", () => {
  it.each(["../src/index.ts", "../src/Cloudflare.ts", "../src/Worker.ts"])(
    "%s imports no Node module",
    async (entry) => {
      // An SSR build keeps each Node built-in as an import, so a `node:` import of any module it
      // reaches shows here. Alchemy's own modules stay external: Alchemy bundles them for workerd.
      // They are named by specifier: `ssr.external` keeps no TypeScript source out, which both
      // are in this repository.
      const file = fileURLToPath(new URL(entry, import.meta.url));
      const output = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          ssr: file,
          write: false,
          minify: false,
          rolldownOptions: { external: [/^alchemy(\/|$)/, /^@alchemy\.run\/cloudflare(\/|$)/] },
        },
        ssr: { noExternal: true, target: "webworker" },
      });
      const chunks = (Array.isArray(output) ? output : [output]).flatMap((result) =>
        "output" in result ? result.output : [],
      );
      const code = chunks.map((chunk) => ("code" in chunk ? chunk.code : "")).join("\n");
      expect(code.length).toBeGreaterThan(1000);
      expect(code).not.toMatch(
        /\b(from|import|require)\s*\(?\s*["'](node:|(fs|path|url|os|crypto|util|stream|child_process)["'/])/,
      );
    },
  );
});
