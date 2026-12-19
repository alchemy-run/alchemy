import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { initialCwd } from "alchemy/Util/Node";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Providers } from "../Providers.ts";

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
      const purgeZone = yield* core.purgePullZoneCache;
      const purgeUrl = yield* core.purgeUrl;

      const accessOf = (
        zone: AssetDeploymentProps["storageZone"],
      ): BunnyBindings.StorageZoneAccess => ({
        name: Effect.succeed(zone.name),
        region: Effect.succeed(zone.region),
        password: Effect.succeed(zone.password),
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

      return {
        // A deployment is the files of one storage zone: they are deleted
        // with the zone, which `StorageZone`'s list already enumerates.
        list: () => Effect.succeed([]),

        // The files in the zone are the state: report the ones that are
        // still there, with the checksum bunny.net holds now.
        read: Effect.fn(function* ({ olds, output }) {
          if (output === undefined || olds === undefined) return output;
          // A zone's password stops working when the zone is deleted: its
          // files went with it.
          const observed = yield* observe(accessOf(olds.storageZone)).pipe(
            Effect.catchTag("Unauthorized", () => Effect.undefined),
          );
          if (observed === undefined) return undefined;
          const files: Record<string, string> = {};
          for (const file of Object.keys(output.files)) {
            const checksum = observed.files.get(file);
            if (checksum !== undefined) files[file] = checksum;
          }
          return { ...output, files, fileCount: Object.keys(files).length };
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const zone = accessOf(news.storageZone);
          // Against the process's initial cwd: build directories are stored
          // relative to it, and a sibling build may chdir this process.
          const root = path.resolve(initialCwd, news.sourcePath);

          // Observe: the local tree and the zone's.
          const local = yield* walkLocal(root, news.exclude ?? []);
          const prepared = yield* Effect.forEach(
            local,
            (file) =>
              Effect.gen(function* () {
                const body = yield* fs.readFile(path.join(root, file));
                const hash = yield* sha256(body);
                return { file, body, checksum: hash.toUpperCase() };
              }),
            { concurrency: 16 },
          );
          // A new zone's password is refused for its first seconds.
          const observed = yield* observe(zone).pipe(
            Effect.retry({
              while: (error) => error._tag === "Unauthorized",
              schedule: Schedule.spaced("2 seconds"),
              times: 10,
            }),
          );

          // Sync: upload what is missing or different. The checksum makes
          // bunny.net reject a body that arrived damaged.
          const changed = prepared.filter(
            ({ file, checksum }) => observed.files.get(file) !== checksum,
          );
          yield* Effect.forEach(
            changed,
            ({ file, body, checksum }) => uploadFile(zone, { path: file, body, checksum }),
            { concurrency: 8, discard: true },
          );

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
              deleteFile(zone, { path: target }).pipe(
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
              yield* purgeZone({ id: pullZoneId });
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
          // `Unauthorized`: the zone, and its files, are already deleted.
          yield* Effect.forEach(
            Object.keys(output.files),
            (file) =>
              deleteFile(zone, { path: file }).pipe(
                Effect.catchTag(["ObjectNotFound", "Unauthorized"], () => Effect.void),
              ),
            { concurrency: 8, discard: true },
          );
        }),
      };
    }),
  );
