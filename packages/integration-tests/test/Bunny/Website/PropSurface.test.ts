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
      () =>
        Bunny.Website.SolidStart("S", {
          rootDir: "./app",
          env: { GREETING: "Hello" },
          nitro: { prerender: { routes: ["/about"] } },
        }),
      () => Bunny.Website.TanStackStart("T", { rootDir: "./app", domain: "app.example.com" }),
      () =>
        Bunny.Website.TanStackStart("T", {
          // @ts-expect-error TanStack Start has no Nitro option block
          nitro: {},
        }),
      () =>
        Bunny.Website.Nuxt("N", {
          nuxt: { runtimeConfig: { public: { apiBase: "https://api.example.com" } } },
          storage: { region: "NY" },
        }),
      () => Bunny.Website.Waku("W", { waku: { srcDir: "app", distDir: "out", basePath: "/" } }),
      () =>
        Bunny.Website.Waku("W", {
          // @ts-expect-error not a waku config key the composite forwards
          waku: { adapter: "node" },
        }),
      () => Bunny.Website.Octane("O", { rootDir: "./app", memo: false, dev: {} }),
      () => Bunny.Website.SvelteKit("K", { rootDir: "./app", kit: { paths: { relative: false } } }),
      () =>
        Bunny.Website.SvelteKit("K", {
          // @ts-expect-error maps would not describe the one bundled Edge Script
          sourcemap: true,
        }),
      () =>
        Bunny.Website.ReactRouter("R", { env: { GREETING: "Hello" }, storage: { region: "NY" } }),
      () => Bunny.Website.Vocs("D", { outDir: "build", domain: "docs.example.com" }),
      () =>
        Bunny.Website.Foldkit("F", {
          output: "server",
          vite: { outDir: "build" },
          assets: { notFoundHandling: "404-page" },
        }),
      () =>
        Bunny.Website.Foldkit("F", {
          // @ts-expect-error a browser-only build is the default, not an output
          output: "spa",
        }),
      () => Bunny.Website.EffectUI("E", { output: "static", vite: { base: "/docs/" } }),
      () =>
        Bunny.Website.EffectUI("E", {
          // @ts-expect-error spa sugar replaced by assets.notFoundHandling
          spa: true,
        }),
      () => Bunny.Website.Vinext("X", { rootDir: "./app", env: { GREETING: "Hello" } }),
      () =>
        Bunny.Website.Vinext("X", {
          // @ts-expect-error vinext runs in an Edge Script: only Next.js takes an image repository
          push: { repository: "ghcr.io/acme/web" },
        }),
      () =>
        Bunny.Website.Nextjs("J", {
          rootDir: "./app",
          push: { repository: "ghcr.io/acme/web" },
          registry: 42,
          container: { regions: ["DE", "NY"], autoscaling: { min: 2, max: 4 } },
          domain: { name: "app.example.com", dns: Bunny.DNS.Adapter() },
        }),
      () =>
        Bunny.Website.Nextjs("J", {
          // @ts-expect-error the container's endpoints are the site's to declare
          container: { endpoints: {} },
        }),
    ];

    it("pins the shared website props at the type level", () => {
      expect(_pins.length).toBe(27);
    });
  },
);
