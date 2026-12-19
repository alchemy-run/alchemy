import { expect } from "@alchemy.run/test";
import * as core from "@distilled.cloud/bunny/core";
import { checkStorage, StorageCredentials } from "@distilled.cloud/bunny/Credentials";
import * as scripting from "@distilled.cloud/bunny/scripting";
import * as storage from "@distilled.cloud/bunny/storage";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";

export const tags = ["provider:bunny", "provider:bunny:website", "live"];

/** Clones live under the workspace so fixtures resolve hoisted packages. */
export const tempRoot = pathe.resolve(import.meta.dirname, "../../../.tmp");

/** `https://<name>.b-cdn.net` */
export const pullZoneUrl = /^https:\/\/[a-z0-9-]+\.b-cdn\.net$/;

export interface Page {
  readonly status: number;
  readonly body: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

/** One GET of the deployed site with status, body, and headers. */
export const fetchPage = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const body = yield* response.text;
    return {
      status: response.status,
      body,
      headers: response.headers as Readonly<Record<string, string | undefined>>,
    } satisfies Page;
  }).pipe(Effect.timeout("15 seconds"), Effect.provide(FetchHttpClient.layer));

/** Poll `url` until `check` holds: 2 s × 25 by default (a new pull zone answers within seconds). */
export const waitForPage = (
  url: string,
  check: (page: Page) => boolean,
  options: { spacing?: Duration.Input; times?: number } = {},
) =>
  fetchPage(url).pipe(
    Effect.flatMap((page) =>
      check(page)
        ? Effect.succeed(page)
        : Effect.fail(new Error(`${url} not ready: ${page.status} ${page.body.slice(0, 200)}`)),
    ),
    Effect.retry({
      schedule: Schedule.spaced(options.spacing ?? "2 seconds"),
      times: options.times ?? 25,
    }),
  );

/**
 * Whether a response came through the site's pull zone: bunny's edge names
 * itself in `server` and stamps the zone's id and a cache verdict.
 */
export const viaCdn = (page: Page, pullZoneId: number) =>
  (page.headers["server"] ?? "").startsWith("BunnyCDN-") &&
  page.headers["cdn-pullzone"] === String(pullZoneId) &&
  ["HIT", "MISS", "EXPIRED", "BYPASS", "STALE", "REVALIDATED", "UPDATING"].includes(
    page.headers["cdn-cache"] ?? "",
  );

/** Out-of-band: the names in one directory of a storage zone (`""` is the root). */
export const zoneFiles = (
  zone: { name: string; region: string; password: Redacted.Redacted<string> },
  directory = "",
) =>
  Effect.gen(function* () {
    const checked = yield* checkStorage({ password: zone.password, region: zone.region });
    const entries = yield* storage
      .listFiles({ storageZoneName: zone.name, path: directory === "" ? undefined : directory })
      .pipe(Effect.provide(Layer.succeed(StorageCredentials, Effect.succeed(checked))));
    return entries.map((entry) => entry.ObjectName ?? "").sort();
  });

const untilGone = <E, R>(probe: Effect.Effect<"found" | "gone", E, R>) =>
  probe.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 15,
    }),
  );

/** Assert nothing of a destroyed site is left: pull zone, storage zone, Edge Script. */
export const assertSiteGone = (site: {
  pullZoneId: number;
  storageZoneId: number;
  scriptId?: number | undefined;
}) =>
  Effect.gen(function* () {
    const pullZone = yield* untilGone(
      core.getPullZone({ id: site.pullZoneId }).pipe(
        Effect.map(() => "found" as const),
        Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
      ),
    );
    expect(pullZone).toBe("gone");
    const storageZone = yield* untilGone(
      core.getStorageZone({ id: site.storageZoneId }).pipe(
        Effect.map((zone) => (zone.Deleted === true ? ("gone" as const) : ("found" as const))),
        Effect.catchTag("StorageZoneNotFound", () => Effect.succeed("gone" as const)),
      ),
    );
    expect(storageZone).toBe("gone");
    if (site.scriptId !== undefined) {
      const script = yield* untilGone(
        scripting.getEdgeScript({ id: site.scriptId }).pipe(
          Effect.map(() => "found" as const),
          Effect.catchTag("EdgeScriptNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(script).toBe("gone");
    }
  });

/** The Edge Script's own log, newest first: why a rendered page failed. */
export const scriptLog = (scriptId: number) =>
  scripting.listEdgeScriptLogs({ scriptId, logsToReturn: 20 }).pipe(
    Effect.map((entries) => JSON.stringify(entries).slice(0, 4000)),
    Effect.catch((error) => Effect.succeed(`(no script log: ${String(error)})`)),
  );
