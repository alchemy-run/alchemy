import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import tailwindcss from "@tailwindcss/vite";
import * as Schema from "effect/Schema";
import { defineConfig, type Plugin } from "vite";
import { FIXTURE_STACKS, replayStage } from "./dev/Fixtures.ts";
import {
  memoryUiState,
  mockStateStore,
  openGate,
  serveDashboard,
  storeClient,
} from "./dev/MockStateStore.ts";

/**
 * `/api/*` of the dev server, through the real dashboard, client and sanitizer, over the mock store of
 * dev/MockStateStore.ts and a stage that replays a deploy: `pnpm dev` needs no Cloudflare account. The
 * UI state is in memory, for one fixed person, until the server stops.
 */
function mockApi(): Plugin {
  return {
    name: "alchemy-dashboard-mock-api",
    apply: "serve",
    configureServer(server) {
      const state = storeClient(
        mockStateStore({
          ...FIXTURE_STACKS,
          "acme/replay": { deploy: replayStage() },
          // With acme/platform/api, a group of the second level.
          "acme/platform/docs": FIXTURE_STACKS["acme/web"] ?? {},
        }),
      );
      const gate = openGate("/");
      const uiState = memoryUiState();
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/")) {
          next();
          return;
        }
        const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
        const method = req.method ?? "GET";
        const headers = new Headers();
        for (const name of ["if-none-match", "content-type", "origin"]) {
          const value = req.headers[name];
          if (typeof value === "string") {
            headers.set(name, value);
          }
        }
        void (method === "GET" || method === "HEAD" ? Promise.resolve(null) : buffer(req))
          .then((body) =>
            serveDashboard(new Request(url, { method, headers, body }), state, gate, uiState),
          )
          .then(async (response) => {
            res.statusCode = response.status;
            response.headers.forEach((value, key) => res.setHeader(key, value));
            res.end(await response.text());
          })
          .catch(next);
      });
    },
  };
}

const PACKAGE_DIR = import.meta.dirname;

// oxlint-disable-next-line effecttsgo/schema-sync -- a hook of a Vite plugin is no Effect
const readManifest = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String, version: Schema.String, license: Schema.String }),
);

/** The licence and notice files of a package, such as `LICENSE` and `THIRD_PARTY_NOTICES.md`. */
const NOTICE_FILE = /^(licen[cs]e|notice|third[-_]party[-_]notices)(\.(md|txt))?$/i;

/**
 * `THIRD-PARTY-NOTICES.txt` in lib/ui: the name, version, licence and the licence and notice files
 * of each package that the build bundles. A bundled package without a licence file fails the build.
 */
function thirdPartyNotices(): Plugin {
  return {
    name: "alchemy-dashboard-third-party-notices",
    apply: "build",
    generateBundle() {
      const own = realpathSync(PACKAGE_DIR);
      const packages = new Set<string>();
      for (const id of this.getModuleIds()) {
        const file = id.split("?")[0] ?? "";
        if (!path.isAbsolute(file) || !existsSync(file)) {
          continue;
        }
        let dir = path.dirname(realpathSync(file));
        while (!existsSync(path.join(dir, "package.json")) && path.dirname(dir) !== dir) {
          dir = path.dirname(dir);
        }
        if (dir !== own && existsSync(path.join(dir, "package.json"))) {
          packages.add(dir);
        }
      }
      const sections = [...packages].map((dir) => {
        const { name, version, license } = readManifest(
          JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")),
        );
        const files = readdirSync(dir)
          .filter((file) => NOTICE_FILE.test(file))
          .sort();
        if (!files.some((file) => /^licen[cs]e/i.test(file))) {
          throw new Error(`The bundled package ${name} has no licence file`);
        }
        return {
          name,
          text: `${name} ${version} (${license})\n\n${files
            .map((name) => readFileSync(path.join(dir, name), "utf8").trim())
            .join("\n\n")}`,
        };
      });
      const separator = `\n\n${"-".repeat(72)}\n\n`;
      this.emitFile({
        type: "asset",
        fileName: "THIRD-PARTY-NOTICES.txt",
        source: `The code in this directory bundles these packages, under their own licences.${separator}${sections
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((section) => section.text)
          .join(separator)}\n`,
      });
    },
  };
}

export default defineConfig({
  root: path.join(PACKAGE_DIR, "ui"),
  plugins: [tailwindcss(), mockApi(), thirdPartyNotices()],
  build: {
    outDir: path.join(PACKAGE_DIR, "lib/ui"),
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: 43141,
  },
});
