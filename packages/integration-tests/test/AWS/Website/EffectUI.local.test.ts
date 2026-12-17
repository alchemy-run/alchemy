import * as AWS from "@alchemy.run/aws";
import { assert, describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import { expectUrlContains } from "../../Cloudflare/Utils/Http.ts";
import {
  effectUIFixture,
  effectUIMemo,
  verifyEffectUIDev,
  verifyEffectUIRendering,
} from "../../Website/EffectUI.ts";

// `dev: true` runs local providers behind the RPC sidecar proxy by default,
// matching the process topology of the real `alchemy dev` command.
const { test } = Test.make({ providers: AWS.providers(), dev: true });

describe(
  "AWS.Website.EffectUI local",
  { tags: ["provider:aws", "provider:aws:website", "local"] },
  () => {
    test.provider(
      "dev renders pages in the app's own Vite dev server with no cloud resources",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const rootDir = yield* effectUIFixture("hybrid");
          const site = yield* stack.deploy(
            AWS.Website.EffectUI("Web", { rootDir, memo: effectUIMemo }),
          );

          // A localhost URL and no cloud resources: proof no AWS call ran.
          expect(site.url).toMatch(/^http:\/\/(localhost|127\.0\.0\.1|\[[0-9a-fA-F:]+\]):\d+\/?$/);
          expect(site.distribution).toBeUndefined();
          expect(site.server).toBeUndefined();
          expect(site.bucket).toBeUndefined();
          yield* verifyEffectUIDev(site.url! as string);

          yield* stack.destroy();
        }),
      { timeout: 300_000 },
    );

    test.provider(
      "preview serves SSR and built assets alongside an API on the same Router",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const rootDir = yield* effectUIFixture("ssr");
          const { site, routerUrl } = yield* stack.deploy(
            Effect.gen(function* () {
              const api = yield* AWS.Lambda.WebFunction("Api", {
                main: pathe.resolve(import.meta.dirname, "fixtures/router-web-function/server.ts"),
                authType: "ApplicationManaged",
                env: { GREETING: "preview" },
              });
              const router = yield* AWS.Website.Router("Router", {
                routes: { "/api/*": { url: api.url } },
              });
              const site = yield* AWS.Website.EffectUI("Web", {
                rootDir,
                output: "server",
                domain: { router },
                dev: { mode: "preview" },
                memo: effectUIMemo,
                forceDestroy: true,
              });
              return { site, routerUrl: router.url };
            }),
          );

          expect(site.bucket).toBeDefined();
          expect(site.server).toBeDefined();
          expect(site.distribution).toBeUndefined();
          assert(typeof routerUrl === "string");
          expect(site.url).toBe(routerUrl);
          yield* verifyEffectUIRendering(routerUrl, "ssr", { runtime: /Node\.js/ });
          yield* expectUrlContains(`${routerUrl}/api/hello`, "greeting=preview path=/api/hello");
          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider(
      "switches a standalone static preview back to the default dev server",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const rootDir = yield* effectUIFixture("spa");
          const props = { rootDir, memo: effectUIMemo, forceDestroy: true };
          const preview = yield* stack.deploy(
            AWS.Website.EffectUI("Web", { ...props, dev: { mode: "preview" } }),
          );
          expect(preview.bucket).toBeDefined();
          expect(preview.distribution).toBeDefined();
          expect(preview.server).toBeUndefined();
          assert(typeof preview.url === "string");
          yield* verifyEffectUIRendering(preview.url, "spa");

          const dev = yield* stack.deploy(AWS.Website.EffectUI("Web", props));
          expect(dev.distribution).toBeUndefined();
          expect(dev.bucket).toBeUndefined();
          assert(typeof dev.url === "string");
          yield* expectUrlContains(dev.url, "/@vite/client");
          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );
  },
);
