import {
  diffMigrations,
  migrationAttributesOf,
  migrationsAttrs,
  migrationsInputOf,
  probeExecutor,
  runMigrations,
  stampedOf,
  type MigrationAttributes,
  type MigrationsInput,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import * as database from "@distilled.cloud/bunny/database";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { makeMigrationExecutor } from "./Sql.ts";

/** bunny.net answered a database call with something no database has. */
export class DatabaseUnexpectedResponse extends Data.TaggedError("DatabaseUnexpectedResponse")<{
  readonly message: string;
}> {}

export interface DatabaseProps {
  /**
   * Name of the database: a slug (lowercase letters, digits and hyphens) of
   * at most 16 characters. If omitted, a unique name is generated. bunny.net
   * does not require names to be unique; the database is identified by its
   * id.
   *
   * bunny.net can't rename a database, so changing it replaces the database
   * and its data is deleted with it.
   */
  name?: string;
  /**
   * Where the data is stored at rest: `eu-west-1` (Europe) or `us-east-1`
   * (North America).
   *
   * Changing it replaces the database, and its data is deleted with it.
   * @default the storage region of the first primary region's continent, else `eu-west-1`
   */
  storageRegion?: string;
  /**
   * Codes of the regions that accept writes (`DE`, `UK`, `NY`, `SG`, …). At
   * least one. Changed in place.
   * @default ["DE"]
   */
  primaryRegions?: string[];
  /**
   * Codes of the regions that serve reads from a replica. Changed in place.
   * @default []
   */
  replicaRegions?: string[];
  /**
   * SQL migrations to apply on deploy. Accepts a directory path, a
   * `Drizzle.Schema` resource, or `{ dir, table? }`.
   *
   * Bookkeeping lives in Alchemy's `__alchemy_migrations` table. Migrations
   * run over the database's SQL API with a full-access token that the deploy
   * mints for ten minutes and never stores.
   *
   * History is forward-only and linear. A new file must sort after every
   * applied one, or the deploy fails with `NonLinearMigrationHistoryError`;
   * an edited or deleted applied file fails with
   * `RewrittenMigrationHistoryError`. See
   * [Migrations](https://alchemy.run/sql/effect-sql/migrations#change-migration-history-safely).
   */
  migrations?: MigrationsInput;
}

export interface DatabaseAttributes extends MigrationAttributes {
  /** Id of the database (`db_<ULID>`). */
  databaseId: string;
  /** Name of the database. */
  name: string;
  /** DNS hostname of the database's libSQL and SQL API endpoint. */
  hostname: string;
  /** libSQL connection URL (`libsql://<hostname>`), for `@libsql/client`. */
  url: string;
  /** HTTPS URL (`https://<hostname>`) of the SQL API (`/v2/pipeline`). */
  httpUrl: string;
  /** Where the data is stored at rest. */
  storageRegion: string;
  /** Codes of the regions that accept writes, sorted. */
  primaryRegions: string[];
  /** Codes of the regions that serve reads from a replica, sorted. */
  replicaRegions: string[];
  /** Maximum size of the database in bytes. */
  sizeMaxBytes: number;
}

/**
 * Props for {@link Database.lookup}: find a database this stack doesn't
 * manage by its id, or by its name. Names are not unique on bunny.net; when
 * several databases share the name, the first one listed is returned.
 */
export interface DatabaseLookup {
  /** Id of the database (`db_<ULID>`). Wins over `name`. */
  databaseId?: string;
  /** Name of the database. */
  name?: string;
}

export type Database = Resource<
  "Bunny.Database.Database",
  DatabaseProps,
  DatabaseAttributes,
  never,
  Providers,
  DatabaseLookup
>;

/**
 * A Bunny Database: a managed SQLite-compatible (libSQL) database with one or
 * more primary regions and optional read replicas, queried with a libSQL
 * client or over HTTP.
 *
 * bunny.net has no tags or labels. Alchemy recognises a database as its own
 * by the generated name; a database found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 * @see https://docs.bunny.net/database
 *
 * ### Creating a database
 * **Example:** Database in the default region
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {});
 * ```
 *
 * **Example:** Primary in New York with replicas in Europe and Asia
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {
 *   name: "app",
 *   primaryRegions: ["NY"],
 *   replicaRegions: ["DE", "SG"],
 * });
 * ```
 *
 * ### Migrations
 * Point `migrations` at a folder of `.sql` files (or a `Drizzle.Schema`).
 * Pending migrations are applied in order on each deploy, over the
 * database's SQL API. The deploy mints its own short-lived token; there is
 * nothing to configure.
 *
 * **Example:** Apply migrations from a directory
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {
 *   migrations: "./migrations",
 * });
 * ```
 *
 * **Example:** Keep history in a table of your own
 * ```typescript
 * const db = yield* Bunny.Database.Database("Db", {
 *   migrations: { dir: "./migrations", table: "schema_migrations" },
 * });
 * ```
 *
 * ### Connecting from a runtime
 * `Bunny.Database.Connect` gives a Worker, Function or Edge Script the
 * database's libSQL URL and a token of its own, bound as a secret. The token
 * is minted once and kept across deploys. Pass the connection to
 * `SQL.LibSQL`, `Drizzle.LibSQL` or `@libsql/client`.
 *
 * **Example:** Query from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as SQL from "@alchemy.run/sql/SQLite";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Db;
 *     const conn = yield* Bunny.Database.Connect(db);
 *     const sql = yield* SQL.LibSQL(conn);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const users = yield* sql`SELECT id, name FROM users`;
 *         return yield* HttpServerResponse.json(users);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
 * ) {}
 * ```
 *
 * **Example:** Drizzle over a read-only connection
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Drizzle from "@alchemy.run/drizzle/LibSQL";
 * import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * const users = sqliteTable("users", {
 *   id: integer("id").primaryKey(),
 *   name: text("name").notNull(),
 * });
 *
 * export const Db = Bunny.Database.Database("Db", { migrations: "./migrations" });
 *
 * export default class Reports extends Cloudflare.Worker<Reports>()(
 *   "Reports",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const db = yield* Db;
 *     const conn = yield* Bunny.Database.Connect(db, { authorization: "read-only" });
 *     const drizzle = yield* Drizzle.LibSQL(conn);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const rows = yield* drizzle.select().from(users);
 *         return yield* HttpServerResponse.json(rows);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Database.ConnectHttp)),
 * ) {}
 * ```
 *
 * ### Looking up an existing database
 * `Database.lookup` references a database Alchemy doesn't manage. It is read
 * during plan and deploy, never created, updated or deleted.
 *
 * **Example:** Reference a database created in the dashboard
 * ```typescript
 * const db = Bunny.Database.Database.lookup({ name: "app" });
 * ```
 *
 * @resource
 * @product Bunny Database
 */
export const Database = Resource<Database>("Bunny.Database.Database");

const DEFAULT_PRIMARY_REGIONS = ["DE"];
const DEFAULT_STORAGE_REGION = "eu-west-1";
const NAME_MAX_LENGTH = 16;

// bunny.net caps names at 16 characters, so `createPhysicalName` keeps only
// its hash and instance suffix: 16 base32 characters.
const databaseName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: NAME_MAX_LENGTH });

/**
 * The shape of a generated name. bunny.net has no tags, and 16 characters
 * leave no room for the stack and stage, so this is the only mark `list` can
 * go by.
 */
const looksGenerated = (name: string) => /^[a-z2-7]{16}$/.test(name);

const regionCodes = (regions: ReadonlyArray<string> | undefined) =>
  (regions ?? []).map((region) => region.toUpperCase()).sort();

const primaryCodes = (regions: ReadonlyArray<string> | undefined) =>
  regionCodes(regions?.length ? regions : DEFAULT_PRIMARY_REGIONS);

const sameRegions = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((region, i) => region === b[i]);

const toAttrs = (db: database.DatabaseV3, migrations: MigrationAttributes): DatabaseAttributes => {
  // `Url` is `libsql://<hostname>/`.
  const hostname = db.Url.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "");
  return {
    databaseId: db.Id,
    name: db.Name,
    hostname,
    url: `libsql://${hostname}`,
    httpUrl: `https://${hostname}`,
    storageRegion: db.StorageRegion,
    primaryRegions: regionCodes(db.PrimaryRegions),
    replicaRegions: regionCodes(db.ReplicasRegions),
    sizeMaxBytes: db.SizeMaxBytes,
    ...migrations,
  };
};

export const DatabaseProvider = () =>
  Provider.effect(
    Database,
    Effect.gen(function* () {
      const create = yield* database.createDatabaseV3;
      const get = yield* database.getDatabaseV3;
      const update = yield* database.updateDatabaseV3;
      const del = yield* database.deleteDatabaseV3;
      const list = yield* database.listDatabasesV3;
      const listConfig = yield* database.listConfigV3;
      const generateToken = yield* database.generateDatabaseTokenV3;
      const client = yield* HttpClient.HttpClient;

      // The list's `search` matches substrings, so filter to the exact name.
      const findByName = (name: string) =>
        list.items({ page: 1, perPage: 1000, search: name }).pipe(
          Stream.filter((db) => db.Name === name),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const getById = (databaseId: string) =>
        get({ db_id: databaseId }).pipe(
          Effect.map((res) => res.Db),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );

      const observe = Effect.fn(function* (databaseId: string | undefined, name: string) {
        if (databaseId !== undefined) {
          const db = yield* getById(databaseId);
          if (db) return db;
        }
        return yield* findByName(name);
      });

      // The storage region on the first primary region's continent; only
      // Europe and North America have one, so the rest store in Europe.
      const defaultStorageRegion = Effect.fn(function* (primaryRegion: string | undefined) {
        const config = yield* listConfig({});
        const group = config.PrimaryRegions.find((region) => region.Id === primaryRegion)?.Group;
        const storage =
          config.StorageRegionAvailable.find((region) => region.Group === group) ??
          config.StorageRegionAvailable[0];
        return storage?.Id ?? DEFAULT_STORAGE_REGION;
      });

      // Deploy-time SQL runs with a full-access token that expires in ten
      // minutes. bunny.net can only revoke every token of a database at
      // once, which would break the user's own, so it is left to expire.
      const withExecutor = <A, E, R>(
        db: Pick<DatabaseAttributes, "databaseId" | "httpUrl">,
        use: (executor: SqlExecutor) => Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const { Token } = yield* generateToken({
            db_id: db.databaseId,
            Authorization: "full-access",
            ExpiresAt: DateTime.formatIso(now.pipe(DateTime.add({ minutes: 10 }))),
          });
          // A just-created database can refuse its first queries.
          const executor = yield* probeExecutor(
            makeMigrationExecutor({ url: db.httpUrl, token: Token }, client),
          );
          return yield* use(executor);
        });

      return {
        stables: ["databaseId", "name", "hostname", "url", "httpUrl", "storageRegion"],

        list: () =>
          list.items({ page: 1, perPage: 1000 }).pipe(
            Stream.filter((db) => looksGenerated(db.Name)),
            Stream.map((db) => toAttrs(db, migrationAttributesOf(undefined))),
            Stream.runCollect,
            Effect.map((dbs) => [...dbs]),
          ),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news)) return undefined;
          if (output) {
            const name = yield* databaseName(id, news.name);
            if (
              name !== output.name ||
              (news.storageRegion !== undefined && news.storageRegion !== output.storageRegion)
            ) {
              // Names aren't unique, but `read` and `reconcile` find a
              // database by its name when state has no id: under a name the
              // user chose, the old database goes first so the new one is
              // never mistaken for it.
              return { action: "replace", deleteFirst: news.name !== undefined } as const;
            }
          }
          if (yield* diffMigrations({ news, output })) {
            return { action: "update" } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* databaseName(id, olds?.name));
          const db = yield* observe(output?.databaseId, name);
          if (!db) return undefined;
          const attrs = toAttrs(db, migrationAttributesOf(output));
          // bunny.net has no tags: a database found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* databaseName(id, news.name));
          const primaryRegions = primaryCodes(news.primaryRegions);
          const replicaRegions = regionCodes(news.replicaRegions);

          // Observe, then ensure. Creating is not idempotent (names aren't
          // unique), so a database a crashed deploy left under this name is
          // found by `observe` and reused.
          const observed = yield* observe(output?.databaseId, name);
          const createDatabase = Effect.gen(function* () {
            yield* session.note(`Creating database ${name}...`);
            const storageRegion =
              news.storageRegion ?? (yield* defaultStorageRegion(primaryRegions[0]));
            const { DbId } = yield* create({
              Name: name,
              StorageRegion: storageRegion,
              PrimaryRegions: primaryRegions,
              ReplicasRegions: replicaRegions,
            });
            const db = yield* getById(DbId);
            if (!db) {
              return yield* new DatabaseUnexpectedResponse({
                message: `bunny.net database "${name}" (${DbId}) vanished after create`,
              });
            }
            return db;
          });
          const existing = observed ?? (yield* createDatabase);

          // Sync the regions against what the database has now.
          const inSync =
            sameRegions(regionCodes(existing.PrimaryRegions), primaryRegions) &&
            sameRegions(regionCodes(existing.ReplicasRegions), replicaRegions);
          const db = inSync
            ? existing
            : (yield* update({
                db_id: existing.Id,
                PrimaryRegions: primaryRegions,
                ReplicasRegions: replicaRegions,
              })).Db;
          const attrs = toAttrs(db, migrationAttributesOf(undefined));

          // A new database is probed, so reconcile returns only once it
          // answers queries. Then sync the schema, last.
          if (!observed) yield* withExecutor(attrs, () => Effect.void);
          const migrationsInput = migrationsInputOf(news);
          const run = migrationsInput
            ? yield* runMigrations({
                input: migrationsInput,
                stamped: stampedOf(output),
                withExecutor: (apply) => withExecutor(attrs, apply),
              })
            : undefined;

          return { ...attrs, ...migrationsAttrs({ input: migrationsInput, run, output }) };
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ db_id: output.databaseId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ databaseId, name }) {
          const db =
            databaseId !== undefined
              ? yield* getById(databaseId)
              : name !== undefined
                ? yield* findByName(name)
                : undefined;
          return db ? toAttrs(db, migrationAttributesOf(undefined)) : undefined;
        }),
      };
    }),
  );
