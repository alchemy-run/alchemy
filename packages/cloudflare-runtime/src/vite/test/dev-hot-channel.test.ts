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

// `import.meta.hot.send()` goes to the dev server through the module runner
// Durable Object. A request whose response has no body ends as soon as the
// handler returns, so the send has to be kept alive with `waitUntil` or the
// message is lost (upstream cloudflare/workers-sdk#17612).
const WORKER = `
export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    import.meta.hot.send("test:ping", { pathname });
    return pathname === "/empty" ? new Response(null, { status: 204 }) : new Response("ok");
  },
};
`;

async function startDevServer() {
  await fs.mkdir(TMP_ROOT, { recursive: true });
  const root = await fs.mkdtemp(path.join(TMP_ROOT, "hot-channel-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const entry = path.join(root, "worker.js");
  await fs.writeFile(entry, WORKER);

  const server = await vite.createServer({
    root,
    configFile: false,
    cacheDir: path.join(root, ".vite"),
    logLevel: "silent",
    server: { port: 0 },
    plugins: [
      cloudflareVitePlugin({
        main: entry,
        compatibilityDate: "2026-03-10",
        worker: { name: "vite-plugin-hot-channel-test", bindings: [] },
      }),
    ],
  });
  cleanups.push(() => server.close());
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) {
    throw new Error("Dev server did not report a local URL");
  }
  return { server, url };
}

describe("import.meta.hot.send()", () => {
  test.each(["/body", "/empty"])(
    "reaches the dev server from a request answered with %s",
    async (pathname) => {
      const { server, url } = await startDevServer();
      const received = new Promise<unknown>((resolve) => {
        for (const environment of Object.values(server.environments)) {
          environment.hot.on("test:ping", (data: unknown) => resolve(data));
        }
      });
      const response = await fetch(new URL(pathname, url), {
        signal: AbortSignal.timeout(20_000),
      });
      await response.arrayBuffer();
      await expect(
        Promise.race([
          received,
          new Promise((_, reject) => setTimeout(() => reject(new Error("no hot message")), 10_000)),
        ]),
      ).resolves.toEqual({ pathname });
    },
    60_000,
  );
});
