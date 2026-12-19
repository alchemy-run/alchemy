import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { initialCwd } from "alchemy/Util/Node";
import { sha256 } from "alchemy/Util/sha256";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Providers } from "../Providers.ts";

/** The storage zone a deployment uploads to is not on the account (any more). */
export class AssetDeploymentZoneNotFound extends Data.TaggedError("AssetDeploymentZoneNotFound")<{
  /** Name of the storage zone. */
  readonly zone: string;
  /**
   * The zone was looked for by name in the account's list, which trails a
   * new zone by seconds, so a zone made moments ago may be the one missing.
   */
  readonly byName: boolean;
}> {
  override get message() {
    return `Storage zone "${this.zone}" does not exist on this bunny.net account.`;
  }
}

/**
 * The storage zone exists and refuses the deployment's password: it was
 * reset, or is not this zone's.
 */
export class AssetDeploymentZoneAccessDenied extends Data.TaggedError(
  "AssetDeploymentZoneAccessDenied",
)<{
  /** Name of the storage zone. */
  readonly zone: string;
  /** The zone changed moments ago: a new zone refuses its password for its first seconds. */
  readonly recent: boolean;
}> {
  override get message() {
    return `Storage zone "${this.zone}" refused its password (401). Pass the zone's current read-write password: \`storageZone: zone\` of a \`Bunny.Storage.StorageZone\` always carries it.`;
  }
}

export interface AssetDeploymentProps {
  /**
   * Storage zone the files are uploaded to: a `Bunny.Storage.StorageZone`,
   * or its name, region and read-write password. The deployment owns every
   * file in the zone: a file that is not in `sourcePath` is deleted.
   */
  storageZone: {
    /** Name of the storage zone. */
    name: string;
    /** Code of the zone's main region, which picks the storage host. */
    region: string;
    /** The zone's read-write password. */
    password: Redacted.Redacted<string>;
    /**
     * Id of the storage zone, which a `Bunny.Storage.StorageZone` carries.
     * When the storage host refuses the password, the zone is read by this
     * id to tell a deleted zone from a wrong password; without it the zone
     * is searched for by name.
     */
    storageZoneId?: number;
  };
  /**
   * Local directory to upload, relative to where the deploy runs.
   */
  sourcePath: string;
  /**
   * Names of files in `sourcePath` that are not uploaded, relative to it.
   * @default []
   */
  exclude?: string[];
  /**
   * Pull zone that serves the storage zone. After a deploy that changed or
   * deleted files, their URLs are purged from its cache; a change to an HTML
   * file purges the whole zone, since a page is cached under several URLs.
   * Omit to purge nothing.
   */
  pullZone?: {
    /** Id of the pull zone. */
    pullZoneId: number;
    /** Hostname of the pull zone, `<name>.b-cdn.net`. */
    hostname: string;
  };
  /**
   * Any value that identifies what renders the site's pages (an Edge
   * Script's release, a container image). When it changes, the whole pull
   * zone is purged: the edge may hold rendered pages (`s-maxage`) that no
   * uploaded file accounts for.
   */
  purgeKey?: string;
  /**
   * A path of the pull zone and the body it answers once the site's new
   * server is the one answering (a framework site's Edge Script answers its
   * release this way). The deploy uploads the new files, waits up to 30
   * seconds for that answer, and only then deletes the files the previous
   * server's pages still link to and purges the cache. If the answer never
   * comes (a zone that refuses the deploying machine, say) the deploy goes
   * on, with a warning.
   */
  serving?: {
    /** Path to request, e.g. `/.alchemy-release`. */
    path: string;
    /** The exact response body that means the new server answers. */
    body: string;
  };
}

export interface AssetDeploymentAttributes {
  /** Name of the storage zone the files are in. */
  storageZoneName: string;
  /** Hash of the uploaded file set: it changes when any file's path or content does. */
  version: string;
  /** Number of files in the zone after the deploy. */
  fileCount: number;
  /** SHA-256 (upper-case hex) of every uploaded file, keyed by its path in the zone. */
  files: Record<string, string>;
  /** Paths the last deploy uploaded because they were new or had changed. */
  uploaded: string[];
  /** Paths the last deploy deleted from the zone because `sourcePath` no longer has them. */
  deleted: string[];
  /** What the last deploy purged from the pull zone: `"all"`, or the purged URLs. */
  purged: "all" | string[];
  /** The `purgeKey` of the last deploy. */
  purgeKey?: string | undefined;
}

export type AssetDeployment = Resource<
  "Bunny.Website.AssetDeployment",
  AssetDeploymentProps,
  AssetDeploymentAttributes,
  never,
  Providers
>;

/**
 * The files of a website in a bunny.net storage zone: a local directory,
 * synced into the zone and purged from the pull zone that serves it.
 *
 * A deploy lists the zone, uploads the files whose SHA-256 differs from the
 * one bunny.net stores (or that are missing), deletes the files and
 * directories the local directory no longer has, and purges what changed
 * from the pull zone's cache. Destroying it deletes the files it uploaded.
 * `Bunny.Website.StaticSite` and the framework sites use it; reach for it
 * directly when you manage the storage zone and pull zone yourself.
 *
 * :::caution
 * The deployment owns the whole storage zone: every file in it that is not
 * in `sourcePath` is deleted on deploy, including files something else
 * uploaded (user uploads, another deployment). Give the site a storage zone
 * of its own.
 * :::
 *
 * ### Deploying files
 * **Example:** Upload a build directory behind a pull zone
 * ```typescript
 * const zone = yield* Bunny.Storage.StorageZone("Files", {});
 * const cdn = yield* Bunny.CDN.PullZone("Cdn", {
 *   storageZoneId: zone.storageZoneId,
 * });
 * const files = yield* Bunny.Website.AssetDeployment("Assets", {
 *   storageZone: zone,
 *   sourcePath: "./dist",
 *   pullZone: cdn,
 * });
 * ```
 *
 * **Example:** Upload without purging
 * ```typescript
 * const zone = yield* Bunny.Storage.StorageZone("Files", {});
 * const files = yield* Bunny.Website.AssetDeployment("Assets", {
 *   storageZone: zone,
 *   sourcePath: "./public",
 *   exclude: ["drafts.json"],
 * });
 * ```
 *
 * @resource
 * @product Edge Storage
 */
export const AssetDeployment = Resource<AssetDeployment>("Bunny.Website.AssetDeployment");

/** How long after a zone changed a refused password is put down to the zone being new. */
const NEW_ZONE_MILLIS = 120_000;

/** Past this many changed URLs one purge of the whole zone is cheaper than a call each. */
const MAX_URL_PURGES = 20;

const isHtml = (file: string) => /\.html?$/i.test(file);

export const AssetDeploymentProvider = () =>
  Provider.effect(
    AssetDeployment,
    Effect.gen(function* () {
      const listFiles = yield* BunnyBindings.withStorageCredentials(storage.listFiles);
      const uploadFile = yield* BunnyBindings.withStorageCredentials(storage.uploadFile);
      const deleteFile = yield* BunnyBindings.withStorageCredentials(storage.deleteFile);
      const listZones = yield* core.listStorageZones;
      const getZone = yield* core.getStorageZone;
      const purgeZone = yield* core.purgePullZoneCache;
      const purgeUrl = yield* core.purgeUrl;
      const http = yield* HttpClient.HttpClient;

      /**
       * Whether the edge answered `url` from its cache, and when it stored
       * that copy (`cdn-cachedat`; on a miss, now). A raw request rather
       * than a distilled call: its target is the site, not bunny.net's API.
       */
      const edgeCopy = (url: string) =>
        http.get(url).pipe(
          Effect.flatMap((response) =>
            Effect.as(response.text, {
              hit: response.headers["cdn-cache"] === "HIT",
              storedAt: response.headers["cdn-cachedat"],
            }),
          ),
          Effect.timeout("5 seconds"),
          // No answer: nothing to compare, so nothing to wait for.
          Effect.orElseSucceed(() => ({ hit: false, storedAt: undefined })),
        );

      const accessOf = (
        zone: AssetDeploymentProps["storageZone"],
      ): BunnyBindings.StorageZoneAccess => ({
        name: Effect.succeed(zone.name),
        region: Effect.succeed(zone.region),
        password: Effect.succeed(zone.password),
      });

      /**
       * Why the storage host answered 401. It answers the same for a deleted
       * zone, a wrong or reset password and a zone's first seconds, so the
       * account API decides: only a zone it no longer lists is gone.
       */
      const refused = Effect.fn(function* (zone: AssetDeploymentProps["storageZone"]) {
        const name = zone.name;
        const id = zone.storageZoneId;
        // By id when the zone carries it: the list's `search` trails a new
        // zone by seconds, which is when a zone refuses its password. The
        // search matches substrings, so filter to the exact name.
        const found =
          id === undefined
            ? yield* listZones.items({ page: 1, perPage: 1000, search: name }).pipe(
                Stream.filter((listed) => listed.Name === name),
                Stream.runHead,
                Effect.map(Option.getOrUndefined),
              )
            : yield* getZone({ id }).pipe(
                Effect.catchTag("StorageZoneNotFound", () => Effect.undefined),
              );
        if (found === undefined || found.Deleted === true) {
          return yield* new AssetDeploymentZoneNotFound({ zone: name, byName: id === undefined });
        }
        // bunny.net writes UTC without a zone designator.
        const modified = found.DateModified;
        const at = modified === undefined ? NaN : Date.parse(modified.replace(/Z?$/, "Z"));
        const now = yield* Clock.currentTimeMillis;
        return yield* new AssetDeploymentZoneAccessDenied({
          zone: name,
          // A date that can't be read doesn't rule a new zone out.
          recent: Number.isNaN(at) || now - at < NEW_ZONE_MILLIS,
        });
      });

      interface Observed {
        /** Checksum of every file in the zone, by path. */
        readonly files: Map<string, string>;
        /** Every directory in the zone, as `a/b/`. */
        readonly directories: string[];
      }

      /** The zone's whole tree: the storage API lists one directory per call. */
      const observe = (zone: BunnyBindings.StorageZoneAccess) => {
        const observed: Observed = { files: new Map(), directories: [] };
        const walk = (directory: string): Effect.Effect<void, storage.ListFilesError> =>
          listFiles(zone, { path: directory === "" ? undefined : directory }).pipe(
            Effect.flatMap((entries) =>
              Effect.forEach(
                entries,
                (entry) => {
                  const path = `${directory}${entry.ObjectName ?? ""}`;
                  if (entry.IsDirectory === true) {
                    observed.directories.push(`${path}/`);
                    return walk(`${path}/`);
                  }
                  observed.files.set(path, (entry.Checksum ?? "").toUpperCase());
                  return Effect.void;
                },
                { concurrency: 8, discard: true },
              ),
            ),
          );
        return Effect.as(walk(""), observed);
      };

      /** Every file under `root`, POSIX-relative, sorted. */
      const walkLocal = Effect.fn(function* (root: string, exclude: readonly string[]) {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        if (!(yield* fs.exists(root))) return [] as string[];
        const names = yield* fs.readDirectory(root, { recursive: true });
        const files: string[] = [];
        for (const name of names) {
          const relative = name.replaceAll("\\", "/");
          if (exclude.includes(relative)) continue;
          const stat = yield* fs.stat(path.join(root, name));
          if (stat.type === "File") files.push(relative);
        }
        return files.sort();
      });

      /** Every local file with its bytes and the checksum bunny.net keeps for them. */
      const prepare = Effect.fn(function* (root: string, exclude: readonly string[]) {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const local = yield* walkLocal(root, exclude);
        return yield* Effect.forEach(
          local,
          (file) =>
            Effect.gen(function* () {
              const body = yield* fs.readFile(path.join(root, file));
              const hash = yield* sha256(body);
              return { file, body, checksum: hash.toUpperCase() };
            }),
          { concurrency: 16 },
        );
      });

      return {
        // A deployment is the files of one storage zone: they are deleted
        // with the zone, which `StorageZone`'s list already enumerates.
        list: () => Effect.succeed([]),

        // The props say where the files are, not what they hold: a changed,
        // added or removed file is an update no prop shows.
        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = path.resolve(initialCwd, news.sourcePath);
          // A directory that isn't built (yet) says nothing about the files.
          if (!(yield* fs.exists(root))) return undefined;
          const prepared = yield* prepare(root, news.exclude ?? []);
          const same =
            prepared.length === Object.keys(output.files).length &&
            prepared.every(({ file, checksum }) => output.files[file] === checksum);
          return same ? undefined : ({ action: "update" } as const);
        }),

        // The files in the zone are the state: report the ones that are
        // still there, with the checksum bunny.net holds now.
        read: Effect.fn(function* ({ olds, output }) {
          if (output === undefined || olds === undefined) return output;
          const observed = yield* observe(accessOf(olds.storageZone)).pipe(
            Effect.catchTag("Unauthorized", () => Effect.undefined),
          );
          if (observed === undefined) {
            // Refused: the files went with a deleted zone. A zone that is
            // still there (its password was reset) keeps its files, and the
            // next deploy reads them with the current password.
            return yield* refused(olds.storageZone).pipe(
              Effect.catchTags({
                AssetDeploymentZoneNotFound: () => Effect.undefined,
                AssetDeploymentZoneAccessDenied: () => Effect.succeed(output),
              }),
            );
          }
          const files: Record<string, string> = {};
          for (const file of Object.keys(output.files)) {
            const checksum = observed.files.get(file);
            if (checksum !== undefined) files[file] = checksum;
          }
          return { ...output, files, fileCount: Object.keys(files).length };
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const path = yield* Path.Path;
          const zone = accessOf(news.storageZone);
          // Against the process's initial cwd: build directories are stored
          // relative to it, and a sibling build may chdir this process.
          const root = path.resolve(initialCwd, news.sourcePath);

          // Observe: the local tree and the zone's.
          const prepared = yield* prepare(root, news.exclude ?? []);
          const local = prepared.map(({ file }) => file);
          // A new zone's password is refused for its first seconds (measured
          // 2026-12-19: 3 s). Any other refusal fails, naming the zone.
          // The refusal comes and goes while the password spreads (seen
          // 2026-12-19: a listing answered, then an upload was refused 1.5 s
          // later), so every storage call of the sync waits it out.
          const settled = <A, R>(
            call: Effect.Effect<
              A,
              storage.ListFilesError | storage.UploadFileError | storage.DeleteFileError,
              R
            >,
          ) =>
            call.pipe(
              Effect.catchTag("Unauthorized", () => refused(news.storageZone)),
              Effect.retry({
                // A zone found by name only may be too new for the list to
                // return: that is waited out like a new zone's refusal.
                while: (error) =>
                  (error._tag === "AssetDeploymentZoneAccessDenied" && error.recent) ||
                  (error._tag === "AssetDeploymentZoneNotFound" && error.byName),
                schedule: Schedule.spaced("2 seconds"),
                times: 10,
              }),
            );
          const observed = yield* settled(observe(zone));

          // Sync: upload what is missing or different. The checksum makes
          // bunny.net reject a body that arrived damaged.
          const changed = prepared.filter(
            ({ file, checksum }) => observed.files.get(file) !== checksum,
          );
          yield* Effect.forEach(
            changed,
            ({ file, body, checksum }) => settled(uploadFile(zone, { path: file, body, checksum })),
            { concurrency: 8, discard: true },
          );

          // The previous server keeps answering for seconds after its
          // successor is published (measured 2026-12-19: 2 s for a new Edge
          // Script release, 0.9 to 3.9 s for a script newly attached to the
          // pull zone), and its pages link to files deleted below. Wait for
          // the new one to answer before taking them away.
          if (news.pullZone !== undefined && news.serving !== undefined) {
            const url = `https://${news.pullZone.hostname}${news.serving.path}`;
            const body = news.serving.body;
            const answers = yield* http.get(url).pipe(
              Effect.flatMap((response) => response.text),
              Effect.map((text) => text === body),
              Effect.timeout("5 seconds"),
              // A hostname that doesn't answer yet is not serving.
              Effect.orElseSucceed(() => false),
              Effect.repeat({
                schedule: Schedule.spaced("500 millis"),
                until: (serving) => serving,
                times: 60,
              }),
            );
            if (!answers) {
              yield* Effect.logWarning(
                `${url} did not answer the new release within 30 seconds; the previous one may still be serving.`,
              );
            }
          }

          // Sync: delete what the local tree no longer has. A directory
          // without any wanted file goes in one call, with everything in it.
          const wanted = new Set(local);
          const staleDirectories = observed.directories.filter(
            (directory) => !local.some((file) => file.startsWith(directory)),
          );
          const topStale = staleDirectories.filter(
            (directory) =>
              !staleDirectories.some((other) => other !== directory && directory.startsWith(other)),
          );
          const deleted = [...observed.files.keys()].filter((file) => !wanted.has(file)).sort();
          const loose = deleted.filter(
            (file) => !topStale.some((directory) => file.startsWith(directory)),
          );
          yield* Effect.forEach(
            [...topStale, ...loose],
            (target) =>
              settled(deleteFile(zone, { path: target })).pipe(
                Effect.catchTag("ObjectNotFound", () => Effect.void),
              ),
            { concurrency: 8, discard: true },
          );

          // Purge what a cache may hold: a file that existed and changed, or
          // was deleted. A page is cached under several URLs (`/about`,
          // `/about/`, a single-page app's deep links), so a new, changed or
          // deleted HTML file purges the zone.
          const uploaded = changed.map(({ file }) => file);
          const stale = [...uploaded.filter((file) => observed.files.has(file)), ...deleted];
          let purged: AssetDeploymentAttributes["purged"] = [];
          if (news.pullZone !== undefined && observed.files.size > 0) {
            const { pullZoneId, hostname } = news.pullZone;
            if (
              [...uploaded, ...deleted].some(isHtml) ||
              stale.length > MAX_URL_PURGES ||
              // Another renderer: every page the edge kept is stale.
              (output !== undefined && output.purgeKey !== news.purgeKey)
            ) {
              // A zone purge returns before the edge drops anything:
              // measured 2026-12-19, a replaced response was still served
              // for 0.4 to 5 s. bunny.net reports nothing about it, so one
              // stored file is the witness: read through the zone before
              // the purge, the edge holds it, and the purge has arrived
              // once the edge no longer answers with that copy. (A purge of
              // `https://<host>/*` by URL is immediate, but `POST /purge`
              // has an account-wide budget of 20 calls refilled at one per
              // 2 s, which concurrent deploys exhaust.)
              const witness =
                prepared
                  .filter(({ file }) => observed.files.has(file))
                  .sort((a, b) => a.body.length - b.body.length)[0]?.file ??
                [...observed.files.keys()][0]!;
              const held = edgeCopy(
                `https://${hostname}/${witness.split("/").map(encodeURIComponent).join("/")}`,
              );
              const before = yield* held;
              yield* purgeZone({ id: pullZoneId });
              const after = yield* held.pipe(
                Effect.repeat({
                  schedule: Schedule.spaced("500 millis"),
                  until: (copy) => !(copy.hit && copy.storedAt === before.storedAt),
                  times: 30,
                }),
              );
              if (after.hit && after.storedAt === before.storedAt) {
                yield* Effect.logWarning(
                  `Pull zone ${pullZoneId} still serves what it cached before the purge, 15 seconds after it.`,
                );
              }
              purged = "all";
            } else {
              purged = stale.map((file) => `https://${hostname}/${file}`);
              yield* Effect.forEach(purged, (url) => purgeUrl({ url }), {
                concurrency: 4,
                discard: true,
              });
            }
          }

          const files = Object.fromEntries(prepared.map(({ file, checksum }) => [file, checksum]));
          const version = yield* sha256(JSON.stringify(files));
          yield* session.note(
            `Uploaded ${uploaded.length} of ${prepared.length} file(s) to storage zone ${news.storageZone.name}, deleted ${deleted.length}` +
              (deleted.length > 0 ? ` (${deleted.join(", ")})` : ""),
          );
          return {
            storageZoneName: news.storageZone.name,
            version,
            fileCount: prepared.length,
            files,
            uploaded,
            deleted,
            purged,
            purgeKey: news.purgeKey,
          } satisfies AssetDeploymentAttributes;
        }),

        delete: Effect.fn(function* ({ olds, output }) {
          const zone = accessOf(olds.storageZone);
          yield* Effect.forEach(
            Object.keys(output.files),
            (file) =>
              deleteFile(zone, { path: file }).pipe(
                Effect.catchTag("ObjectNotFound", () => Effect.void),
              ),
            { concurrency: 8, discard: true },
          ).pipe(
            // Refused: nothing is left to delete only when the zone itself
            // is gone. A zone that is still there fails, naming it.
            Effect.catchTag("Unauthorized", () =>
              refused(olds.storageZone).pipe(
                Effect.catchTag("AssetDeploymentZoneNotFound", () => Effect.void),
              ),
            ),
          );
        }),
      };
    }),
  );
