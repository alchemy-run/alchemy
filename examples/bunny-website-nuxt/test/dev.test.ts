/**
 * True `alchemy dev` end-to-end: spawns the real CLI, which runs Nuxt's own
 * dev server as the local `Website.Server` provider. No Edge Script, no
 * storage zone and no pull zone are created, and state is local.
 */
import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { DevCli, fetchOk } from "@alchemy.run/test/DevCli";

const root = path.resolve(import.meta.dirname, "..");
// Isolated stage so this suite never fights integ.test.ts over state rows.
const STAGE = "dev-cli-test";
const cli = new DevCli({ root, stage: STAGE });

const pagePath = path.join(root, "app", "pages", "index.vue");
const pageSource = fs.readFileSync(pagePath, "utf8");
const MARKER = "Nuxt on bunny.net";
const MARKER_V2 = "Nuxt on bunny.net [dev-v2]";

afterAll(async () => {
  // Always leave the repo tree clean, even on a mid-reload failure.
  fs.writeFileSync(pagePath, pageSource);
  await cli.stop();
  if (!process.env.NO_DESTROY) cli.destroy();
}, 180_000);

test(
  "alchemy dev serves the Nuxt site locally with hot reload",
  async () => {
    cli.start();
    const url = await cli.outputUrlWhenReady("url", { tries: 180, delayMs: 1000 });

    // Dev identity: Nuxt's dev server, not a pull zone or an Edge Script.
    expect(new URL(url).hostname).toBe("localhost");
    expect(url).not.toContain("b-cdn.net");

    const home = await (await fetchOk(url)).text();
    expect(home).toContain(MARKER);
    // The GREETING from alchemy.run.ts reaches the dev server.
    expect(home).toContain("Hello from Nuxt on bunny.net!");
    const about = await fetchOk(new URL("/about", url));
    expect(about.status).toBe(200);
    const api = await (await fetchOk(new URL("/api/hello", url))).json();
    expect(api).toEqual({ greeting: "Hello from Nuxt on bunny.net!" });
    const file = await (await fetchOk(new URL("/robots.txt", url))).text();
    expect(file).toContain("User-agent: *");

    // Nuxt serves the edited page without a deploy.
    fs.writeFileSync(pagePath, pageSource.replace(MARKER, MARKER_V2));
    await cli.pollUntil(
      "hot-reloaded page (v2 marker)",
      async () => {
        try {
          const res = await fetch(url);
          if (!res.ok) return undefined;
          return (await res.text()).includes(MARKER_V2) ? true : undefined;
        } catch {
          return undefined;
        }
      },
      { tries: 120, delayMs: 500 },
    );
  },
  { timeout: 600_000 },
);
