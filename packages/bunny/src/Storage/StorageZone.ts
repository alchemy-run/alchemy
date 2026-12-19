import * as core from "@distilled.cloud/bunny/core";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered a storage zone without the members every zone has. */
export class StorageZoneUnexpectedResponse extends Data.TaggedError(
  "StorageZoneUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/**
 * A replication region can't be removed from a storage zone once added.
 * Replace the zone (change its `name`) to drop one.
 */
export class StorageZoneReplicationRegionRemoval extends Data.TaggedError(
  "StorageZoneReplicationRegionRemoval",
)<{
  readonly zoneName: string;
  readonly regions: ReadonlyArray<string>;
}> {
  override get message() {
    return `bunny.net can't remove replication regions (${this.regions.join(", ")}) from storage zone "${this.zoneName}".`;
  }
}

/** Storage tier: `standard` is HDD, `edge` is SSD. */
export type StorageZoneTier = "standard" | "edge";

export interface StorageZoneProps {
  /**
   * Name of the storage zone, unique across all of bunny.net. If omitted, a
   * unique name is generated. 4 to 64 lowercase letters, digits and hyphens.
   *
   * Changing it replaces the zone, and its files are deleted with it.
   */
  name?: string;
  /**
   * Code of the main storage region (`DE`, `UK`, `SE`, `NY`, `LA`, `SG`,
   * `SYD`, `BR`, `JH`).
   *
   * Changing it replaces the zone.
   * @default "DE"
   */
  region?: string;
  /**
   * Codes of the regions the zone's files are replicated to. Regions can be
   * added in place; bunny.net can't remove one, so dropping a region fails
   * the deploy.
   * @default []
   */
  replicationRegions?: string[];
  /**
   * Storage tier: `standard` (HDD) or `edge` (SSD).
   *
   * Changing it replaces the zone.
   * @default "standard"
   */
  tier?: StorageZoneTier;
  /**
   * Whether the zone accepts FTP connections.
   * @default false
   */
  ftpEnabled?: boolean;
  /**
   * Whether the zone accepts SFTP connections.
   * @default false
   */
  sftpEnabled?: boolean;
  /**
   * Path of the file served for a request that matches no file, e.g.
   * `/404.html`.
   */
  custom404FilePath?: string;
  /**
   * Answer a missing file with status 200 and the `custom404FilePath` file
   * instead of 404. Single-page apps use it to route on the client.
   * @default false
   */
  rewrite404To200?: boolean;
}

export interface StorageZoneAttributes {
  /** Numeric id of the storage zone. */
  storageZoneId: number;
  /** Name of the storage zone, also its username for FTP and the storage API. */
  name: string;
  /** Code of the main storage region. */
  region: string;
  /** Codes of the regions the zone replicates to. */
  replicationRegions: string[];
  /** Storage tier. */
  tier: StorageZoneTier;
  /** Host of the storage API and FTP for this zone, e.g. `storage.bunnycdn.com`. */
  storageHostname: string;
  /** Password with read and write access to the zone's files. */
  password: Redacted.Redacted<string>;
  /** Password with read-only access to the zone's files. */
  readOnlyPassword: Redacted.Redacted<string>;
  /** Whether the zone accepts FTP connections. */
  ftpEnabled: boolean;
  /** Whether the zone accepts SFTP connections. */
  sftpEnabled: boolean;
  /** Path of the file served for a missing file. */
  custom404FilePath: string | undefined;
  /** Whether a missing file is answered with status 200. */
  rewrite404To200: boolean;
}

/**
 * Props for {@link StorageZone.lookup}: find a storage zone this stack
 * doesn't manage by its name.
 */
export interface StorageZoneLookup {
  /** Name of the storage zone. */
  name: string;
}

export type StorageZone = Resource<
  "Bunny.Storage.StorageZone",
  StorageZoneProps,
  StorageZoneAttributes,
  never,
  Providers,
  StorageZoneLookup
>;

/**
 * A bunny.net Edge Storage zone: a bucket of files in one main region,
 * optionally replicated to others, that a pull zone serves over the CDN.
 *
 * bunny.net has no tags or labels. Alchemy recognises a zone as its own by
 * the generated name; a zone found under a `name` you chose, with no prior
 * state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Changing `name`, `region` or `tier` replaces the storage zone, and its
 * files are deleted with it. The new zone starts empty, with a new id and
 * new passwords.
 * :::
 * @see https://docs.bunny.net/docs/storage
 *
 * ### Creating a storage zone
 * **Example:** Storage zone in the default region
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 * ```
 *
 * **Example:** SSD storage in New York, replicated to Europe and Asia
 * ```typescript
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {
 *   region: "NY",
 *   replicationRegions: ["DE", "SG"],
 *   tier: "edge",
 * });
 * ```
 *
 * ### Hosting a single-page app
 * **Example:** Serve `index.html` for every unknown path
 * ```typescript
 * const site = yield* Bunny.Storage.StorageZone("Site", {
 *   custom404FilePath: "/index.html",
 *   rewrite404To200: true,
 * });
 * ```
 *
 * ### Serving through a pull zone
 * A storage zone is private: its files are reached with its password, not a
 * public URL. Put a pull zone in front of it to serve them over the CDN, on
 * `<name>.b-cdn.net`.
 *
 * **Example:** A pull zone with the storage zone as its origin
 * ```typescript
 * const files = yield* Bunny.Storage.StorageZone("Files", {});
 *
 * const cdn = yield* Bunny.CDN.PullZone("Cdn", {
 *   storageZoneId: files.storageZoneId,
 * });
 * ```
 *
 * **Example:** Uploading a local directory on every deploy
 * ```typescript
 * // Uploads `./public`, deletes what is no longer there, and purges the
 * // changed URLs from the pull zone's cache.
 * const assets = yield* Bunny.Website.AssetDeployment("Assets", {
 *   storageZone: files,
 *   sourcePath: "./public",
 *   pullZone: cdn,
 * });
 * ```
 *
 * ### Binding to a runtime
 * `Bunny.Storage.ReadZone`, `WriteZone` and `ReadWriteZone` give a runtime a
 * client for the zone's files. Binding one stores the zone's name, region
 * and password on the host: the read-only password for `ReadZone`, which
 * can't upload or delete, and the full password for the other two, because
 * bunny.net has no write-only one. The credential reaches this zone only.
 * Provide the binding's `*Http` layer on the host.
 *
 * **Example:** Binding a zone to an Edge Script
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Files = Bunny.Storage.StorageZone("Files", {});
 *
 * // The script is served through a pull zone: nothing it answers is cached.
 * const headers = { "cache-control": "no-store" };
 *
 * export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: binds the zone's password into the script as a secret
 *     const zone = yield* Files;
 *     const files = yield* Bunny.Storage.ReadWriteZone(zone);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const path = new URL(request.url, "http://script").pathname.slice(1);
 *         if (request.method === "PUT") {
 *           const body = yield* request.text;
 *           yield* files.uploadFile(path, body);
 *           return HttpServerResponse.text("stored", { status: 201, headers });
 *         }
 *         return yield* files.downloadFile(path).pipe(
 *           Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
 *           Effect.map((text) => HttpServerResponse.text(text, { headers })),
 *           Effect.catchTag("ObjectNotFound", () =>
 *             Effect.succeed(HttpServerResponse.text("not found", { status: 404, headers })),
 *           ),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Read-only access from a Cloudflare Worker
 * ```typescript
 * // src/api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Assets = Bunny.Storage.StorageZone("Assets", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: binds the zone's read-only password into the Worker
 *     const zone = yield* Assets;
 *     const assets = yield* Bunny.Storage.ReadZone(zone);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const files = yield* assets.listFiles("images/");
 *         return yield* HttpServerResponse.json(files.map((file) => file.ObjectName));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadZoneHttp)),
 * ) {}
 * ```
 *
 * ### Runtime operations
 * The calls a bound client makes inside a handler. `files` is the client
 * `Bunny.Storage.ReadWriteZone(zone)` returned; paths are relative to the
 * zone's root.
 *
 * **Example:** Listing a directory
 * ```typescript
 * const objects = yield* files.listFiles("images/");
 * const names = objects.map((object) => object.ObjectName);
 * ```
 *
 * **Example:** Downloading a file
 * ```typescript
 * // `body` is a stream of the file's bytes, read as it is consumed.
 * const file = yield* files.downloadFile("notes/hello.txt");
 * const text = yield* Stream.mkString(Stream.decodeText(file.body));
 * ```
 *
 * **Example:** Uploading a file
 * ```typescript
 * // Replaces the file at the path; missing directories are created.
 * yield* files.uploadFile("notes/hello.txt", "Hello, World!");
 * ```
 *
 * **Example:** Deleting a file or a directory
 * ```typescript
 * yield* files.deleteFile("notes/hello.txt").pipe(
 *   Effect.catchTag("ObjectNotFound", () => Effect.void),
 * );
 * // A path ending in `/` deletes the directory with everything in it.
 * yield* files.deleteFile("notes/");
 * ```
 *
 * ### Looking up an existing storage zone
 * `StorageZone.lookup` references a zone Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a zone created in the dashboard
 * ```typescript
 * const uploads = Bunny.Storage.StorageZone.lookup({ name: "uploads" });
 * ```
 *
 * @resource
 * @product Edge Storage
 */
export const StorageZone = Resource<StorageZone>("Bunny.Storage.StorageZone");

const DEFAULT_REGION = "DE";

const zoneName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 48, delimiter: "-" });

const regionCode = (region: string | undefined) => (region ?? DEFAULT_REGION).toUpperCase();

const regionCodes = (regions: ReadonlyArray<string> | null | undefined) =>
  (regions ?? []).map((region) => region.toUpperCase()).sort();

const tierOf = (tier: core.StorageZoneTier | undefined): StorageZoneTier =>
  tier === 1 ? "edge" : "standard";

/** Replication regions in `current` that `desired` no longer lists. */
const removedRegions = (current: ReadonlyArray<string>, desired: ReadonlyArray<string>) =>
  current.filter((region) => !desired.includes(region));

export const StorageZoneProvider = () =>
  Provider.effect(
    StorageZone,
    Effect.gen(function* () {
      const add = yield* core.addStorageZone;
      const get = yield* core.getStorageZone;
      const update = yield* core.updateStorageZone;
      const del = yield* core.deleteStorageZone;
      const list = yield* core.listStorageZones;

      const toAttrs = Effect.fn(function* (zone: core.StorageZoneModel) {
        if (
          zone.Id === undefined ||
          !zone.Name ||
          !zone.Region ||
          !zone.StorageHostname ||
          !zone.Password ||
          !zone.ReadOnlyPassword
        ) {
          return yield* new StorageZoneUnexpectedResponse({
            message: `bunny.net storage zone "${zone.Name ?? zone.Id}" is missing its id, name, region, hostname or passwords`,
          });
        }
        return {
          storageZoneId: zone.Id,
          name: zone.Name,
          region: zone.Region.toUpperCase(),
          replicationRegions: regionCodes(zone.ReplicationRegions),
          tier: tierOf(zone.ZoneTier),
          storageHostname: zone.StorageHostname,
          password: zone.Password,
          readOnlyPassword: zone.ReadOnlyPassword,
          ftpEnabled: zone.FtpEnabled ?? false,
          sftpEnabled: zone.SftpEnabled ?? false,
          custom404FilePath: zone.Custom404FilePath ?? undefined,
          rewrite404To200: zone.Rewrite404To200 ?? false,
        } satisfies StorageZoneAttributes;
      });

      // The list's `search` matches substrings, so filter to the exact name.
      const findByName = (name: string) =>
        list.items({ page: 1, perPage: 1000, search: name }).pipe(
          Stream.filter((zone) => zone.Name === name && zone.Deleted !== true),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const observe = Effect.fn(function* (zoneId: number | undefined, name: string) {
        if (zoneId !== undefined) {
          const zone = yield* get({ id: zoneId }).pipe(
            Effect.catchTag("StorageZoneNotFound", () => Effect.undefined),
          );
          if (zone && zone.Deleted !== true) return zone;
        }
        const found = yield* findByName(name);
        // The list omits the passwords; read the zone itself.
        return found?.Id === undefined
          ? undefined
          : yield* get({ id: found.Id }).pipe(
              Effect.catchTag("StorageZoneNotFound", () => Effect.undefined),
            );
      });

      return {
        stables: ["storageZoneId", "name", "region", "tier", "storageHostname"],

        // The list omits the passwords, so each owned zone is read itself.
        list: () =>
          list.items({ page: 1, perPage: 1000 }).pipe(
            Stream.filter((zone) => zone.Deleted !== true && looksAlchemyNamed(zone.Name)),
            Stream.mapEffect((zone) =>
              zone.Id === undefined
                ? Effect.undefined
                : get({ id: zone.Id }).pipe(
                    Effect.catchTag("StorageZoneNotFound", () => Effect.undefined),
                  ),
            ),
            Stream.filter((zone) => zone !== undefined),
            Stream.mapEffect(toAttrs),
            Stream.runCollect,
            Effect.map((zones) => [...zones]),
          ),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || !output) return undefined;
          const name = yield* zoneName(id, news.name);
          if (
            name !== output.name ||
            regionCode(news.region) !== output.region ||
            (news.tier ?? "standard") !== output.tier
          ) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* zoneName(id, olds?.name));
          const zone = yield* observe(output?.storageZoneId, name);
          if (!zone) return undefined;
          const attrs = yield* toAttrs(zone);
          // bunny.net has no tags: a zone found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = output?.name ?? (yield* zoneName(id, news.name));
          const replicationRegions = regionCodes(news.replicationRegions);

          // Observe, then ensure. `StorageZoneNameTaken` after a miss is a
          // race with a peer reconcile; read it back.
          const observed = yield* observe(output?.storageZoneId, name);
          const zone =
            observed ??
            (yield* add({
              Name: name,
              Region: regionCode(news.region),
              ReplicationRegions: replicationRegions,
              ZoneTier: news.tier === "edge" ? 1 : 0,
              FtpEnabled: news.ftpEnabled ?? false,
              SftpEnabled: news.sftpEnabled ?? false,
            }).pipe(Effect.catchTag("StorageZoneNameTaken", () => observe(undefined, name))));
          if (zone?.Id === undefined) {
            return yield* new StorageZoneUnexpectedResponse({
              message: `bunny.net storage zone "${name}" is taken, but this account can't see it`,
            });
          }

          // Sync the mutable settings against what the zone has now.
          const current = yield* toAttrs(zone);
          const removed = removedRegions(current.replicationRegions, replicationRegions);
          if (removed.length > 0) {
            return yield* new StorageZoneReplicationRegionRemoval({
              zoneName: name,
              regions: removed,
            });
          }
          const desired = {
            ftpEnabled: news.ftpEnabled ?? false,
            sftpEnabled: news.sftpEnabled ?? false,
            custom404FilePath: news.custom404FilePath,
            rewrite404To200: news.rewrite404To200 ?? false,
          };
          const inSync =
            current.ftpEnabled === desired.ftpEnabled &&
            current.sftpEnabled === desired.sftpEnabled &&
            current.custom404FilePath === desired.custom404FilePath &&
            current.rewrite404To200 === desired.rewrite404To200 &&
            current.replicationRegions.length === replicationRegions.length;
          if (inSync) return current;

          yield* update({
            id: zone.Id,
            FtpEnabled: desired.ftpEnabled,
            SftpEnabled: desired.sftpEnabled,
            ReplicationZones: replicationRegions,
            // An empty string clears the path; null leaves it unchanged.
            Custom404FilePath: desired.custom404FilePath ?? "",
            Rewrite404To200: desired.rewrite404To200,
          });
          const updated = yield* get({ id: zone.Id });
          return yield* toAttrs(updated);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.storageZoneId }).pipe(
            Effect.catchTag("StorageZoneNotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const zone = yield* observe(undefined, name);
          return zone ? yield* toAttrs(zone) : undefined;
        }),
      };
    }),
  );
