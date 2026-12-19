import * as Fly from "@alchemy.run/fly";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as pathe from "pathe";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";

const { test } = Test.make({ providers: Fly.providers(), dev: true });

const fixtureDir = pathe.resolve(
  import.meta.dirname,
  "../../Cloudflare/Website/staticsite-fixture",
);
const tempRoot = pathe.resolve(import.meta.dirname, "../../../.tmp");

describe(
  "Fly.Website.StaticSite local",
  { tags: ["provider:fly", "provider:fly:website", "local"] },
  () => {
    test.provider(
      "dev builds and serves outdir locally with no cloud resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const cwd = yield* cloneFixture(fixtureDir, {
            prefix: "alchemy-staticsite-fly-local-",
            tempRoot,
            entries: ["src", "build.sh"],
          });

          const deployed = yield* stack.deploy(
            Effect.gen(function* () {
              const site = yield* Fly.Website.StaticSite("Blog", {
                path: cwd,
                build: { command: "bash build.sh", output: "dist" },
              });
              return { site };
            }),
          );

          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const url = deployed.site.url;
          expect(url).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/);
          expect(deployed.site.service).toBeUndefined();
          expect(deployed.site.app).toBeUndefined();
          expect(deployed.site.ip).toBeUndefined();
          expect(deployed.site.ipv6).toBeUndefined();
          expect(yield* fs.exists(path.join(cwd, "serve-node.mjs"))).toBe(false);

          yield* expectUrlContains(`${url}/`, "StaticSite fixture v1", {
            timeout: "90 seconds",
            label: "dev staticsite index",
          });

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "isolates sibling StaticSites, skips plan-time writes, and honors notFoundHandling and htmlHandling",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const client = yield* HttpClient.HttpClient;
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-staticsite-isolated-" });

          yield* fs.writeFileString(
            path.join(cwd, "build-a.sh"),
            [
              "#!/usr/bin/env bash",
              "set -euo pipefail",
              "mkdir -p dist-a",
              'echo "<h1>SITE_A_INDEX</h1>" > dist-a/index.html',
              'echo "<h1>SITE_A_ABOUT</h1>" > dist-a/about.html',
              'echo "<h1>SITE_A_404</h1>" > dist-a/404.html',
            ].join("\n"),
          );
          yield* fs.writeFileString(
            path.join(cwd, "build-b.sh"),
            [
              "#!/usr/bin/env bash",
              "set -euo pipefail",
              "mkdir -p dist-b",
              'echo "<h1>SITE_B_INDEX</h1>" > dist-b/index.html',
            ].join("\n"),
          );

          const program = Effect.gen(function* () {
            const siteA = yield* Fly.Website.StaticSite("SiteA", {
              path: cwd,
              build: { command: "bash build-a.sh", output: "dist-a" },
              assets: {
                notFoundHandling: "404-page",
                htmlHandling: "drop-trailing-slash",
              },
            });
            const siteB = yield* Fly.Website.StaticSite("SiteB", {
              path: cwd,
              build: { command: "bash build-b.sh", output: "dist-b" },
              assets: {
                notFoundHandling: "single-page-application",
              },
            });
            return { siteA, siteB };
          });

          // Planning must not create serve-node.mjs or outdirs on disk.
          yield* stack.plan(program);
          expect(yield* fs.exists(path.join(cwd, "serve-node.mjs"))).toBe(false);
          expect(yield* fs.exists(path.join(cwd, "dist-a"))).toBe(false);
          expect(yield* fs.exists(path.join(cwd, "dist-b"))).toBe(false);

          const { siteA, siteB } = yield* stack.deploy(program);
          expect(yield* fs.exists(path.join(cwd, "serve-node.mjs"))).toBe(false);

          const originA = String(siteA.url).replace(/\/+$/, "");
          const originB = String(siteB.url).replace(/\/+$/, "");

          yield* expectUrlContains(`${originA}/`, "SITE_A_INDEX", {
            timeout: "30 seconds",
            label: "siteA index",
          });
          yield* expectUrlContains(`${originA}/about`, "SITE_A_ABOUT", {
            label: "siteA htmlHandling drop-trailing-slash",
          });
          const missA = yield* client.get(`${originA}/does-not-exist`);
          expect(missA.status).toBe(404);
          expect(yield* missA.text).toContain("SITE_A_404");

          yield* expectUrlContains(`${originB}/`, "SITE_B_INDEX", {
            timeout: "30 seconds",
            label: "siteB index",
          });
          const missB = yield* client.get(`${originB}/deep/route`);
          expect(missB.status).toBe(200);
          expect(yield* missB.text).toContain("SITE_B_INDEX");

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );
  },
);
