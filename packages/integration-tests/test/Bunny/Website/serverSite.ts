import { expect } from "@alchemy.run/test";
import * as core from "@distilled.cloud/bunny/core";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Redacted from "effect/Redacted";
import {
  assertSiteGone,
  fetchPage,
  pullZoneUrl,
  scriptLog,
  viaCdn,
  waitForPage,
  zoneFiles,
} from "./site.ts";

/** What the middleware sets on a stored file that is not content-hashed. */
const STORED = "public, max-age=0, s-maxage=31536000, must-revalidate";
/** What it sets on a file of the framework's content-hashed directory. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** bunny.net's limit on one Edge Script. */
const SCRIPT_LIMIT = 10 * 1024 * 1024;

/** The parts of a deployed server-rendered `Bunny.Website.*` the lifecycle reads. */
export interface DeployedSite {
  readonly url: unknown;
  readonly storageZone:
    | {
        readonly storageZoneId: number;
        readonly name: string;
        readonly region: string;
        readonly password: Redacted.Redacted<string>;
      }
    | undefined;
  readonly pullZone: { readonly pullZoneId: number } | undefined;
  readonly server: { readonly scriptId: number; readonly scriptType: string } | undefined;
  readonly assets: { readonly deleted: readonly string[]; readonly purged: unknown } | undefined;
}

/** A source edit and the page that shows it after a redeploy. */
interface Edit {
  /** File, relative to the project root. */
  readonly file: string;
  readonly from: string;
  readonly to: string;
  /** Path of the page that must then contain `to`. */
  readonly path: string;
}

/**
 * The lifecycle every server-rendered framework site goes through on
 * bunny.net: deploy, check the wiring out of band, a rendered page and an
 * API route through the CDN, stored files with their cache policy, a
 * redeploy that changes pages and deletes a file, destroy.
 */
export const serverSiteLifecycle = <E1, R1, E2, R2>(options: {
  readonly framework: string;
  /** `stack.deploy(program)`: run once to create and again to update. */
  readonly deploy: Effect.Effect<DeployedSite, E1, R1>;
  readonly destroy: Effect.Effect<unknown, E2, R2>;
  readonly rootDir: string;
  /** Strings only a render in the script produces on `/` (the first is waited for). */
  readonly home: readonly [string, ...string[]];
  /** An API route that echoes a query parameter, and what it answers for one. */
  readonly api: { readonly path: string; readonly body: (echo: string) => string };
  /** Directory of content-hashed files, relative to the client directory. */
  readonly immutableDirectory: string;
  /** A page stored at build time: its path and a string in it. */
  readonly stored?: { readonly path: string; readonly marker: string } | undefined;
  /**
   * Status the framework answers an unknown path with.
   * @default 404
   */
  readonly unknownPathStatus?: number | undefined;
  /** Edits made before the redeploy. */
  readonly edits: readonly Edit[];
  /** Directory of files copied as they are, holding `robots.txt`. @default "public" */
  readonly publicDirectory?: string | undefined;
}) =>
  Effect.gen(function* () {
    const { framework } = options;
    const site = yield* options.deploy;
    const url = site.url as string;
    expect(url).toMatch(pullZoneUrl);
    const storageZone = site.storageZone!;
    const pullZoneId = site.pullZone!.pullZoneId;
    const scriptId = site.server!.scriptId;
    expect(site.server!.scriptType).toBe("middleware");

    // Out of band: the pull zone serves the storage zone and runs the
    // script; the zone holds the client directory, no server file; the
    // script is one middleware module within bunny.net's 10 MB.
    const zone = yield* core.getPullZone({ id: pullZoneId });
    expect(zone.StorageZoneId).toBe(storageZone.storageZoneId);
    expect(zone.MiddlewareScriptId).toBe(scriptId);
    const root = yield* zoneFiles(storageZone);
    expect(root).toContain("robots.txt");
    expect(root.filter((name) => /^serve-|^server$|\.mjs$/.test(name))).toEqual([]);
    const code = (yield* scripting.getEdgeScriptCode({ id: scriptId })).Code ?? "";
    expect(code).toContain("onOriginRequest");
    expect(code.length).toBeLessThan(SCRIPT_LIMIT);
    yield* Effect.logInfo(`${framework} server bundle: ${code.length} bytes`);

    // `/` renders in the script, which sees its environment.
    const deployed = Date.now();
    const home = yield* waitForPage(
      `${url}/`,
      (page) => page.status === 200 && page.body.includes(options.home[0]),
    ).pipe(
      // A page that never renders: say what the script logged.
      Effect.tapError(() => Effect.flatMap(scriptLog(scriptId), Effect.logError)),
    );
    // The script's start and the new hostname's propagation, together.
    yield* Effect.logInfo(`${framework} first rendered page: ${Date.now() - deployed} ms`);
    expect(viaCdn(home, pullZoneId)).toBe(true);
    for (const marker of options.home) expect(home.body).toContain(marker);
    // A rendered page is never kept by the edge.
    expect(home.headers["cache-control"]).toContain("no-store");
    const started = Date.now();
    const again = yield* fetchPage(`${url}/`);
    yield* Effect.logInfo(`${framework} rendered page, warm: ${Date.now() - started} ms`);
    expect(again.headers["cdn-cache"]).not.toBe("HIT");

    // An API route runs in the script too, once per query string.
    for (const echo of ["first", "second"]) {
      const api = yield* waitForPage(
        `${url}${options.api.path}?echo=${echo}`,
        (page) => page.status === 200,
      );
      expect(api.body).toBe(options.api.body(echo));
    }

    // `public/` files and stored pages come from the storage zone through
    // the middleware's cache policy; content-hashed files are immutable.
    const robots = yield* waitForPage(`${url}/robots.txt`, (page) => page.status === 200);
    expect(viaCdn(robots, pullZoneId)).toBe(true);
    expect(robots.body).toContain("robots-marker");
    expect(robots.headers["cache-control"]).toBe(STORED);
    const hashed = (yield* zoneFiles(storageZone, options.immutableDirectory)).find((name) =>
      /\.(js|css)$/.test(name),
    );
    expect(hashed).toMatch(/\.(js|css)$/);
    const chunk = yield* waitForPage(
      `${url}/${options.immutableDirectory}/${hashed}`,
      (page) => page.status === 200,
    );
    expect(chunk.headers["cache-control"]).toBe(IMMUTABLE);
    if (options.stored !== undefined) {
      const marker = options.stored.marker;
      const stored = yield* waitForPage(
        `${url}${options.stored.path}`,
        (page) => page.status === 200 && page.body.includes(marker),
      );
      expect(stored.headers["cache-control"]).toBe(STORED);
    }

    // Redeploy: the changed pages are live, and a deleted file is gone from
    // storage and from the edge.
    const fs = yield* FileSystem.FileSystem;
    for (const edit of options.edits) {
      const file = `${options.rootDir}/${edit.file}`;
      const source = yield* fs.readFileString(file);
      expect(source).toContain(edit.from);
      yield* fs.writeFileString(file, source.replace(edit.from, edit.to));
    }
    yield* fs.remove(`${options.rootDir}/${options.publicDirectory ?? "public"}/robots.txt`);
    const updated = yield* options.deploy;
    expect(updated.url).toBe(url);
    expect(updated.server!.scriptId).toBe(scriptId);
    expect(updated.assets!.deleted).toContain("robots.txt");
    // A changed HTML file purges the zone; without one, each changed URL.
    const purged = updated.assets!.purged;
    expect(purged === "all" || (purged as readonly string[]).includes(`${url}/robots.txt`)).toBe(
      true,
    );
    expect(yield* zoneFiles(storageZone)).not.toContain("robots.txt");
    for (const edit of options.edits) {
      yield* waitForPage(`${url}${edit.path}`, (page) => page.body.includes(edit.to));
    }
    // No longer a stored file: the script answers, with the framework's
    // own page for an unknown path.
    yield* waitForPage(
      `${url}/robots.txt`,
      (page) =>
        page.status === (options.unknownPathStatus ?? 404) && !page.body.includes("robots-marker"),
    );

    yield* options.destroy;
    yield* assertSiteGone({ pullZoneId, storageZoneId: storageZone.storageZoneId, scriptId });
  });
