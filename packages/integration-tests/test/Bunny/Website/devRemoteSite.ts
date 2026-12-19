import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { DeployedSite } from "./serverSite.ts";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  scriptLog,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

/** A dev server's own address: `http://localhost:<port>` or `http://127.0.0.1:<port>`. */
const localUrl = /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/;

/** The dev server's cold start: 2 s × 40. */
const coldStart = { spacing: "2 seconds", times: 40 } as const;

/**
 * `alchemy dev` with an edit: the site is the framework's own dev server
 * and nothing exists on bunny.net. The server renders, an edit shows up
 * without a redeploy, and destroy stops it.
 */
export const devServerLifecycle = <E1, R1, E2, R2>(options: {
  /** `stack.deploy(program)` in a `Test.make({ dev: true })` suite. */
  readonly deploy: Effect.Effect<DeployedSite, E1, R1>;
  readonly destroy: Effect.Effect<unknown, E2, R2>;
  readonly rootDir: string;
  /** A string only a render produces on `/`. */
  readonly home: string;
  /**
   * An edit and the path that then shows `to`, without a redeploy.
   * `undefined`: only check that the dev server answers (a framework whose
   * dev rendering does not work in the Bun sidecar).
   */
  readonly edit:
    | { readonly file: string; readonly from: string; readonly to: string; readonly path: string }
    | undefined;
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

    const edit = options.edit;
    if (edit === undefined) {
      // The dev server is reachable from another process.
      yield* waitForPage(`${url}/`, (page) => page.status === 200, coldStart);
    } else {
      yield* waitForPage(
        `${url}/`,
        (page) => page.status === 200 && page.body.includes(options.home),
        coldStart,
      );
      // An edit shows up on a later request without a redeploy.
      const fs = yield* FileSystem.FileSystem;
      const file = `${options.rootDir}/${edit.file}`;
      const source = yield* fs.readFileString(file);
      expect(source).toContain(edit.from);
      yield* fs.writeFileString(file, source.replace(edit.from, edit.to));
      yield* waitForPage(`${url}${edit.path}`, (page) => page.body.includes(edit.to), coldStart);
    }

    yield* options.destroy;
    const gone = yield* fetchPage(`${url}/`).pipe(
      Effect.as("serving" as const),
      Effect.catch(() => Effect.succeed("stopped" as const)),
    );
    expect(gone).toBe("stopped");
  });

/**
 * `Alchemy.remote()` during dev: the site is deployed to bunny.net for
 * real, renders in its Edge Script, and destroy deletes the live resources
 * (rows stamped `live`).
 */
export const remoteLifecycle = <E1, R1, E2, R2>(options: {
  readonly deploy: Effect.Effect<DeployedSite, E1, R1>;
  readonly destroy: Effect.Effect<unknown, E2, R2>;
  /** A string only a render produces on `/`. */
  readonly home: string;
}) =>
  Effect.gen(function* () {
    const site = yield* options.deploy;
    const url = site.url as string;
    expect(url).toMatch(pullZoneUrl);
    const storageZone = site.storageZone!;
    const pullZoneId = site.pullZone!.pullZoneId;
    const scriptId = site.server!.scriptId;

    // Out of band: the client directory is in the real storage zone.
    expect(yield* zoneFiles(storageZone)).toContain("robots.txt");
    const home = yield* waitForPage(
      `${url}/`,
      (page) => page.status === 200 && page.body.includes(options.home),
    ).pipe(Effect.tapError(() => Effect.flatMap(scriptLog(scriptId), Effect.logError)));
    expect(viaCdn(home, pullZoneId)).toBe(true);

    yield* options.destroy;
    yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId, scriptId });
  });
