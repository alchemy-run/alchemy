import * as Bunny from "@alchemy.run/bunny";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as containers from "@distilled.cloud/bunny/containers";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";
import { Images, repository } from "../Containers/fixtures/images.ts";
import { assertSiteGone, fetchPage, pullZoneUrl, viaCdn, waitForPage, zoneFiles } from "./site.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

const tags = ["provider:bunny", "provider:bunny:website", "local"];

/** A dev server's own address: `http://localhost:<port>` or `http://127.0.0.1:<port>`. */
const localUrl = /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/;

// `next` resolves only from the example's own node_modules. One build at a
// time in that directory: the label is shared with Nextjs.test.ts.
const rootDir = pathe.resolve(import.meta.dirname, "../../../../../examples/bunny-website-nextjs");
const exclusive = "bunny:website-nextjs-example";

describe("Bunny.Website.Nextjs local", { tags }, () => {
  test.provider(
    "alchemy dev runs next dev with no bunny.net resources and no image",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        // No `push`: nothing is built or pushed under `alchemy dev`.
        const site = yield* stack.deploy(
          Effect.gen(function* () {
            return yield* Bunny.Website.Nextjs("Web", {
              rootDir,
              env: { GREETING: "nextjs-bunny-dev-env" },
            });
          }),
        );
        expect(site.url as string).toMatch(localUrl);
        expect(site.storageZone).toBeUndefined();
        expect(site.pullZone).toBeUndefined();
        expect(site.assets).toBeUndefined();
        expect(site.server).toBeUndefined();
        expect(site.application).toBeUndefined();
        const url = (site.url as string).replace(/\/$/, "");

        // The dev server renders the page with `env` in its process, and
        // runs route handlers.
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("nextjs-bunny-dev-env"),
          { spacing: "2 seconds", times: 40 },
        );
        expect(home.body).toContain("Styled with Tailwind CSS");
        const api = yield* waitForPage(`${url}/api/hello`, (page) => page.status === 200);
        expect(JSON.parse(api.body)).toEqual({ hello: "world" });

        yield* stack.destroy();
        const gone = yield* fetchPage(`${url}/`).pipe(
          Effect.as("serving" as const),
          Effect.catch(() => Effect.succeed("stopped" as const)),
        );
        expect(gone).toBe("stopped");
      }),
    { timeout: 120_000, exclusive },
  );

  // One storage zone, one pull zone, one Edge Script and one container
  // instance for under a minute: well under $0.01.
  test.provider(
    "Alchemy.remote() deploys the site to bunny.net during dev",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        const site = yield* stack.deploy(
          Effect.gen(function* () {
            const repo = yield* repository("website-nextjs");
            return yield* Bunny.Website.Nextjs("Web", {
              rootDir,
              push: { repository: repo },
              registry: Images,
              env: { GREETING: "nextjs-bunny-remote-env" },
            });
          }).pipe(Alchemy.remote()),
        );
        const url = site.url as string;
        expect(url).toMatch(pullZoneUrl);
        const storageZone = site.storageZone!;
        const pullZoneId = site.pullZone!.pullZoneId;
        const scriptId = site.server!.scriptId;
        const applicationId = site.application!.applicationId;

        // Out of band: the static files are in the real storage zone and a
        // real container renders the page.
        expect(yield* zoneFiles(storageZone)).toContain("_next");
        expect((yield* containers.getApplication({ appId: applicationId })).status).toBe("active");
        const home = yield* waitForPage(
          `${url}/`,
          (page) => page.status === 200 && page.body.includes("nextjs-bunny-remote-env"),
          { spacing: "3 seconds", times: 20 },
        );
        expect(viaCdn(home, pullZoneId)).toBe(true);

        // Destroy deletes the live zones, script and application (rows
        // stamped `live`).
        yield* stack.destroy();
        yield* assertSiteGone({
          pullZoneId,
          storageZoneId: storageZone.storageZoneId,
          scriptId,
        });
        const gone = yield* containers.getApplication({ appId: applicationId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag(["ApplicationNotFound", "NotFound"], () =>
            Effect.succeed("gone" as const),
          ),
          Effect.repeat({
            schedule: Schedule.spaced("2 seconds"),
            until: (status) => status === "gone",
            times: 10,
          }),
        );
        expect(gone).toBe("gone");
      }),
    { timeout: 120_000, exclusive },
  );
});
