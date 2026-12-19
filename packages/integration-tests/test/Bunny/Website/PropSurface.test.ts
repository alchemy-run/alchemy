import * as Bunny from "@alchemy.run/bunny";
import { describe, expect, it } from "@alchemy.run/test";

describe(
  "Bunny.Website prop surfaces",
  { tags: ["unit", "provider:bunny", "provider:bunny:website"] },
  () => {
    const _pins = [
      () =>
        Bunny.Website.Astro("A", {
          rootDir: "./app",
          env: { GREETING: "Hello" },
          memo: { lockfile: true },
          assets: { notFoundHandling: "404-page" },
          dev: {},
          domain: "app.example.com",
          astro: { output: "static" },
        }),
      () =>
        Bunny.Website.Astro("A", {
          domain: { name: "app.example.com", dns: Bunny.DNS.Adapter(), certificate: true },
          storage: { region: "NY", replicationRegions: ["SG"], tier: "edge" },
        }),
      () =>
        Bunny.Website.Astro("A", {
          // @ts-expect-error bunny.net has no tags
          tags: { team: "web" },
        }),
      () =>
        Bunny.Website.Astro("A", {
          // @ts-expect-error output lives on the astro bag
          output: "static",
        }),
      () =>
        Bunny.Website.Vite("V", {
          assets: { notFoundHandling: "single-page-application" },
          vite: { outDir: "build" },
        }),
      () =>
        Bunny.Website.Vite("V", {
          // @ts-expect-error spa sugar replaced by assets.notFoundHandling
          spa: true,
        }),
      () =>
        Bunny.Website.StaticSite("S", {
          command: "npm run build",
          outdir: "dist",
          spa: true,
          immutableDirectory: "assets",
          dev: { command: "npm run dev" },
        }),
      () =>
        Bunny.Website.StaticSite("S", {
          command: "npm run build",
          outdir: "dist",
          // @ts-expect-error a static site has no framework root
          rootDir: "./app",
        }),
    ];

    it("pins the shared website props at the type level", () => {
      expect(_pins.length).toBe(8);
    });
  },
);
