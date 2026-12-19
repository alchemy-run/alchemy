/**
 * True `alchemy dev` end-to-end: spawns the real CLI, which runs the
 * project's own Vite dev server as the local `Website.Server` provider. No
 * bunny.net resource is created, and state is local.
 */
import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { DevCli, fetchOk } from "@alchemy.run/test/DevCli";

const root = path.resolve(import.meta.dirname, "..");
// Isolated stage so this suite never fights integ.test.ts over state rows.
const STAGE = "dev-cli-test";
const cli = new DevCli({ root, stage: STAGE });

const appPath = path.join(root, "src", "App.ts");
const appSource = fs.readFileSync(appPath, "utf8");
const MARKER = '.children("+")';
const MARKER_V2 = '.children("+ [dev-v2]")';

afterAll(async () => {
  // Always leave the repo tree clean, even on a mid-reload failure.
  fs.writeFileSync(appPath, appSource);
  await cli.stop();
  if (!process.env.NO_DESTROY) cli.destroy();
}, 180_000);

test(
  "alchemy dev renders the Effect UI app locally with live edits",
  async () => {
    cli.start();
    const url = await cli.outputUrlWhenReady("url", { tries: 180, delayMs: 1000 });

    // Dev identity: the project's own dev server, not a pull zone.
    expect(new URL(url).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
    expect(url).not.toContain("b-cdn.net");

    // `HtmlServerVite` renders every page in the dev server, prerendered
    // ones included, so each shows the query's count.
    const about = await (await fetchOk(new URL("/about?count=7", url))).text();
    expect(about).toContain('id="page">About<');
    expect(about).toContain('id="count">7<');

    // The dev server renders the edited component without a deploy.
    fs.writeFileSync(appPath, appSource.replace(MARKER, MARKER_V2));
    await cli.pollUntil(
      "re-rendered page (v2 marker)",
      async () => {
        try {
          const res = await fetch(new URL("/about", url));
          if (!res.ok) return undefined;
          return (await res.text()).includes("+ [dev-v2]") ? true : undefined;
        } catch {
          return undefined;
        }
      },
      { tries: 120, delayMs: 500 },
    );
  },
  { timeout: 600_000 },
);
