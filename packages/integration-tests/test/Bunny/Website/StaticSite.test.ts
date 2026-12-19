import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  tags,
  tempRoot,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

/** Shared with the Azure suite: `node build.mjs` publishes `src/` as `public/`. */
const fixtureDir = pathe.resolve(import.meta.dirname, "../../Azure/Website/fixtures/static-site");

describe("Bunny.Website.StaticSite", { tags }, () => {
  // One storage zone, one pull zone, a few KB: no measurable cost; ~60 s.
  test.provider(
    "storage zone behind a pull zone: deploy, redeploy purges and deletes, no-op plan, destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const cwd = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-static-site-bunny-",
          tempRoot,
          entries: ["build.mjs", "src"],
        });
        const program = Effect.gen(function* () {
          return yield* Bunny.Website.StaticSite("Site", {
            cwd,
            command: "node build.mjs",
            outdir: "public",
            errorPage: "404.html",
            immutableDirectory: "assets",
          });
        });

        const site = yield* stack.deploy(program);
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        // Assets-only: no compute.
        expect(site.server).toBeUndefined();
        expect(site.assets!.fileCount).toBe(4);
        expect(site.assets!.uploaded).toEqual([
          "404.html",
          "assets/app.js",
          "docs/index.html",
          "index.html",
        ]);
        expect(site.assets!.deleted).toEqual([]);
        expect(site.assets!.purged).toEqual([]);

        // Out of band: the zone holds the tree, and the pull zone serves it
        // with no middleware script.
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        expect(yield* zoneFiles(storageZone)).toEqual(["404.html", "assets", "docs", "index.html"]);
        expect(yield* zoneFiles(storageZone, "assets/")).toEqual(["app.js"]);
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId ?? 0).toBe(0);
        expect(`https://${zone.Name}.b-cdn.net`).toBe(url);

        // Through the CDN: browsers revalidate pages and keep hashed files.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("Azure static site fixture"),
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);
        expect(home.headers["content-type"]).toContain("text/html");
        expect(home.headers["cache-control"]).toBe("public, max-age=0");
        const docs = yield* waitForPage(`${url}/docs/`, (page) => page.status === 200);
        expect(docs.body).toContain("Static site fixture docs");
        const script = yield* waitForPage(
          `${url}/assets/app.js`,
          (page) =>
            page.status === 200 && page.headers["cache-control"] === "public, max-age=31536000",
        );
        expect(viaCdn(script, pullZoneId)).toBe(true);
        expect(script.headers["content-type"]).toMatch(/javascript/);
        const missing = yield* waitForPage(`${url}/no-such-page`, (page) => page.status === 404);
        expect(missing.body).toContain("page not found");
        // The edge holds the page now: the redeploy has something to purge.
        const cached = yield* waitForPage(
          `${url}/docs/`,
          (page) => page.headers["cdn-cache"] === "HIT",
        );
        expect(cached.body).not.toContain("BUNNY_REDEPLOY");

        // An unchanged redeploy plans nothing.
        const plan = yield* stack.plan(program);
        expect([...new Set(Object.values(plan.resources).map((node) => node.action))]).toEqual([
          "noop",
        ]);

        // Remove one file and change another: the redeploy syncs both and
        // purges the pull zone.
        const fs = yield* FileSystem.FileSystem;
        yield* fs.remove(`${cwd}/src/assets/app.js`);
        const docsPath = `${cwd}/src/docs/index.html`;
        const html = yield* fs.readFileString(docsPath);
        yield* fs.writeFileString(
          docsPath,
          html.replace("<body>", "<body><!-- BUNNY_REDEPLOY -->"),
        );
        const updated = yield* stack.deploy(program);
        expect(updated.url).toBe(url);
        expect(updated.assets!.fileCount).toBe(3);
        expect(updated.assets!.uploaded).toEqual(["docs/index.html"]);
        expect(updated.assets!.deleted).toEqual(["assets/app.js"]);
        expect(updated.assets!.purged).toBe("all");
        expect(updated.assets!.version).not.toBe(site.assets!.version);
        // The emptied directory went with its file.
        expect(yield* zoneFiles(storageZone)).toEqual(["404.html", "docs", "index.html"]);
        const redeployed = yield* waitForPage(`${url}/docs/`, (page) =>
          page.body.includes("BUNNY_REDEPLOY"),
        );
        expect(viaCdn(redeployed, pullZoneId)).toBe(true);
        const removed = yield* waitForPage(`${url}/assets/app.js`, (page) => page.status === 404);
        expect(removed.body).toContain("page not found");
        // The untouched page was not uploaded again.
        expect((yield* fetchPage(`${url}/`)).body).toContain("Azure static site fixture");

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 120_000 },
  );

  // A DNS zone for a made-up domain (the test account owns none), a storage
  // zone and a pull zone: no measurable cost; ~15 s. Without a real domain
  // bunny.net can't issue the certificate, so `certificate` is off here.
  test.provider(
    "custom domain: a hostname on the pull zone and its CNAME through the DNS adapter",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const label = stack.stage.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const domain = `${label}-website-alchemy-bunny.dev`;
        const name = `www.${domain}`;
        const cwd = yield* cloneFixture(fixtureDir, {
          prefix: "alchemy-static-site-bunny-domain-",
          tempRoot,
          entries: ["build.mjs", "src"],
        });
        const deployed = yield* stack.deploy(
          Effect.gen(function* () {
            const zone = yield* Bunny.DNS.Zone("Zone", { domain });
            const site = yield* Bunny.Website.StaticSite("Site", {
              cwd,
              command: "node build.mjs",
              outdir: "public",
              domain: { name, dns: Bunny.DNS.Adapter({ zone }), certificate: false },
            });
            return { zoneId: zone.zoneId, site };
          }),
        );
        const { site, zoneId } = deployed;
        const pullZoneId = site.pullZone!.pullZoneId;
        // No certificate: the site's URL stays the pull zone's.
        expect(site.url as string).toMatch(pullZoneUrl);
        expect(site.domain!.hostname).toBe(name);
        expect(site.domain!.hasCertificate).toBe(false);
        expect(site.domain!.cnameTarget).toBe(site.pullZone!.hostname);

        // Out of band: the pull zone lists the hostname, and the DNS zone
        // points it at the pull zone.
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(
          (zone.Hostnames ?? []).filter((host) => !host.IsSystemHostname).map((host) => host.Value),
        ).toEqual([name]);
        const records = (yield* core.getDnsZone({ id: zoneId })).Records ?? [];
        // Type 2 is CNAME.
        expect(
          records
            .filter((record) => record.Type === 2)
            .map((record) => `${record.Name} ${record.Value}`),
        ).toEqual([`www ${site.pullZone!.hostname}`]);

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: site.storageZone!.storageZoneId });
        const dnsZone = yield* core.getDnsZone({ id: zoneId, view: 1 }).pipe(
          Effect.map(() => "found" as const),
          Effect.catchTag("DnsZoneNotFound", () => Effect.succeed("gone" as const)),
        );
        expect(dnsZone).toBe("gone");
      }),
    { timeout: 120_000 },
  );
});
