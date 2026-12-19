import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { fetchPage, waitForPage } from "./site.ts";

export const localTags = ["provider:bunny", "provider:bunny:website", "local"];

/** A dev server's own address: `http://localhost:<port>` or `http://127.0.0.1:<port>`. */
const localUrl = /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/;

/** The parts of a `Bunny.Website.*` under `alchemy dev` the check reads. */
interface LocalSite {
  readonly url: unknown;
  readonly storageZone: unknown;
  readonly pullZone: unknown;
  readonly assets: unknown;
  readonly server: unknown;
}

/**
 * What every framework site does under `alchemy dev`: the framework's own
 * dev server on localhost serves the pages, no bunny.net resource exists,
 * and destroy stops the server.
 */
export const devSiteLifecycle = <E1, R1, E2, R2>(options: {
  /** `stack.deploy(program)` in a `Test.make({ dev: true })` suite. */
  readonly deploy: Effect.Effect<LocalSite, E1, R1>;
  readonly destroy: Effect.Effect<unknown, E2, R2>;
  /** Pages the dev server must answer with 200, and a string in each (the first is waited for). */
  readonly pages: readonly [
    { readonly path: string; readonly marker: string },
    ...{ readonly path: string; readonly marker: string }[],
  ];
}) =>
  Effect.gen(function* () {
    const site = yield* options.deploy;
    expect(site.url as string).toMatch(localUrl);
    // Proof no bunny.net call ran.
    expect(site.storageZone).toBeUndefined();
    expect(site.pullZone).toBeUndefined();
    expect(site.assets).toBeUndefined();
    expect(site.server).toBeUndefined();
    const url = (site.url as string).replace(/\/$/, "");

    for (const [index, { path, marker }] of options.pages.entries()) {
      yield* waitForPage(
        `${url}${path}`,
        (page) => page.status === 200 && page.body.includes(marker),
        // The first request waits for the dev server's cold start.
        { spacing: "2 seconds", times: index === 0 ? 40 : 10 },
      );
    }

    yield* options.destroy;
    const gone = yield* fetchPage(`${url}/`).pipe(
      Effect.as("serving" as const),
      Effect.catch(() => Effect.succeed("stopped" as const)),
    );
    expect(gone).toBe("stopped");
  });
