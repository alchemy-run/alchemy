import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vite from "vite";
import { afterEach, describe, expect, test } from "vitest";
import cloudflareVitePlugin from "../plugin.ts";

/** Under `.cache` so a crashed run cannot leave untracked files behind. */
const TMP_ROOT = path.resolve(import.meta.dirname, "../.cache/test-roots");

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

// A dynamic `import()` runs in the module runner Durable Object over RPC. The
// promise is cached by the Worker, so if the request that started it returns
// before it settles, the RPC must outlive that request: otherwise every later
// request awaiting the cached import hangs (upstream cloudflare/workers-sdk#16385).
const files = (outcome: "fulfilled" | "rejected") => ({
  "state.js": `export const state = { released: false, settled: "pending" };`,
  "delayed.js": `
    import { state } from "./state.js";
    while (!state.released) await new Promise((resolve) => setTimeout(resolve, 10));
    ${outcome === "rejected" ? 'throw new Error("import-lifetime-rejection");' : ""}
    export const value = "loaded";
  `,
  "worker.js": `
    import { state } from "./state.js";
    let cached;
    export default {
      async fetch(request) {
        switch (new URL(request.url).pathname) {
          case "/__import-lifetime/kick":
            cached = import("./delayed.js");
            void cached.then(
              () => { state.settled = "fulfilled"; },
              () => { state.settled = "rejected"; },
            );
            return new Response("kicked");
          case "/__import-lifetime/release":
            state.released = true;
            return new Response("released");
          case "/__import-lifetime/state":
            return Response.json(state);
          case "/__import-lifetime/read":
            try {
              return new Response((await cached).value);
            } catch (error) {
              return new Response(error.message, { status: 500 });
            }
          default:
            return new Response("ready");
        }
      },
    };
  `,
});

async function startDevServer(outcome: "fulfilled" | "rejected") {
  await fs.mkdir(TMP_ROOT, { recursive: true });
  const root = await fs.mkdtemp(path.join(TMP_ROOT, "import-lifetime-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files(outcome))) {
    await fs.writeFile(path.join(root, name), source);
  }
  const server = await vite.createServer({
    root,
    configFile: false,
    cacheDir: path.join(root, ".vite"),
    logLevel: "silent",
    server: { port: 0, watch: null },
    plugins: [
      cloudflareVitePlugin({
        main: path.join(root, "worker.js"),
        compatibilityDate: "2026-04-01",
        worker: { name: "vite-plugin-import-lifetime-test", bindings: [] },
      }),
    ],
  });
  cleanups.push(() => server.close());
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) {
    throw new Error("Dev server did not report a local URL");
  }
  return (pathname: string) =>
    fetch(new URL(pathname, url), { signal: AbortSignal.timeout(10_000) });
}

describe("deferred import caller lifetime", () => {
  test.each(["fulfilled", "rejected"] as const)(
    "settles a cached import as %s after the request that started it returned",
    async (outcome) => {
      const request = await startDevServer(outcome);
      expect(await (await request("/")).text()).toBe("ready");
      expect(await (await request("/__import-lifetime/kick")).text()).toBe("kicked");
      expect(await (await request("/__import-lifetime/release")).text()).toBe("released");

      const read = await request("/__import-lifetime/read");
      if (outcome === "fulfilled") {
        expect(read.status).toBe(200);
        expect(await read.text()).toBe("loaded");
      } else {
        expect(read.status).toBe(500);
        expect(await read.text()).toContain("import-lifetime-rejection");
      }
      const state = (await (await request("/__import-lifetime/state")).json()) as {
        settled: string;
      };
      expect(state.settled).toBe(outcome);
    },
    60_000,
  );
});
