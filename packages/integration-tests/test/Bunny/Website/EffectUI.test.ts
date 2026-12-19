import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import { effectUIFixture, effectUIMemo, verifyEffectUIRendering } from "../../Website/EffectUI.ts";
import { assertSiteGone, fetchPage, pullZoneUrl, tags, viaCdn } from "./site.ts";

const { test } = Test.make({ providers: Bunny.providers() });

describe("Bunny.Website.EffectUI", { tags }, () => {
  // One site walked through every rendering mode: one storage zone, one
  // pull zone, an Edge Script while the build has a server, a few hundred
  // requests. No measurable cost.
  test.provider(
    "browser-only, hybrid, SSR and prerendered builds on one site, then destroy",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const deploy = (
          mode: Parameters<typeof effectUIFixture>[0],
          props: Pick<Bunny.Website.EffectUIProps, "output" | "assets">,
        ) =>
          Effect.gen(function* () {
            const rootDir = yield* effectUIFixture(mode);
            return yield* stack.deploy(
              Bunny.Website.EffectUI("Web", { rootDir, ...props, memo: effectUIMemo }),
            );
          });

        // Browser-only: assets-only, and the index page answers deep links.
        // Deliberately no `output` or `assets`: the default is under test.
        const spa = yield* deploy("spa", {});
        const url = spa.url as string;
        expect(url).toMatch(pullZoneUrl);
        expect(spa.server).toBeUndefined();
        const storageZone = spa.storageZone!;
        const pullZoneId = spa.pullZone!.pullZoneId;
        const zone = yield* core.getPullZone({ id: pullZoneId });
        expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
        expect(zone.MiddlewareScriptId ?? 0).toBe(0);
        yield* verifyEffectUIRendering(url, "spa");
        const shell = yield* fetchPage(`${url}/`);
        expect(viaCdn(shell, pullZoneId)).toBe(true);
        expect(shell.headers["cache-control"]).toBe("public, max-age=0");

        // A build with a server handler: the same pull zone gains a
        // middleware Edge Script; prerendered pages stay on storage.
        let scriptId: number | undefined;
        for (const mode of ["hybrid", "ssr"] as const) {
          const site = yield* deploy(mode, { output: "server" });
          expect(site.url).toBe(url);
          expect(site.pullZone!.pullZoneId).toBe(pullZoneId);
          expect(site.server!.scriptType).toBe("middleware");
          scriptId = site.server!.scriptId;
          expect((yield* core.getPullZone({ id: pullZoneId })).MiddlewareScriptId).toBe(scriptId);
          const code = (yield* scripting.getEdgeScriptCode({ id: scriptId })).Code ?? "";
          expect(code).toContain("onOriginRequest");
          expect(code.length).toBeLessThan(10 * 1024 * 1024);
          yield* Effect.logInfo(`EffectUI ${mode} server bundle: ${code.length} bytes`);
          yield* verifyEffectUIRendering(url, mode, { runtime: /BunnyCDN/ });
          // A page rendered per request is never kept by the edge.
          const rendered = yield* fetchPage(`${url}/counter/42?count=5`);
          expect(viaCdn(rendered, pullZoneId)).toBe(true);
          expect(rendered.headers["cache-control"]).toContain("no-store");
        }

        // Prerendered pages only: the Edge Script is deleted, and a path
        // without a page answers the app's 404 page.
        const prerendered = yield* deploy("ssg", {
          output: "static",
          assets: { notFoundHandling: "404-page" },
        });
        expect(prerendered.url).toBe(url);
        expect(prerendered.server).toBeUndefined();
        expect((yield* core.getPullZone({ id: pullZoneId })).MiddlewareScriptId ?? 0).toBe(0);
        const script = yield* scripting.getEdgeScript({ id: scriptId! }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed("gone" as const)),
        );
        expect(script).toBe("gone");
        yield* verifyEffectUIRendering(url, "ssg");

        yield* stack.destroy();
        yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId });
      }),
    { timeout: 240_000 },
  );
});
