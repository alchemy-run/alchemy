import * as DynamoDB from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import * as ydb from "@distilled.cloud/yandex-cloud/ydb_database";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { YandexCloudEnvironment } from "../Environment.ts";
import {
  desiredLabels,
  diffLabels,
  hasAlchemyLabels,
  isAlchemyOwned,
  labelRecord,
  stripInternalLabels,
} from "../Labels.ts";
import { waitOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";

/** Limits of a serverless database. Zero means "the default". */
export interface ServerlessSettings {
  /**
   * The most storage the database may use, in bytes.
   * @default 0 (the default limit, 50 GB)
   */
  storageSizeLimit?: number;
  /**
   * Request capacity units per second the database is throttled at, when
   * {@link enableThrottlingRcuLimit} is set.
   */
  throttlingRcuLimit?: number;
  /**
   * Throttle the database at {@link throttlingRcuLimit} instead of the
   * cloud's quotas.
   * @default false
   */
  enableThrottlingRcuLimit?: boolean;
  /**
   * Request capacity units per second paid for in advance, cheaper than
   * on-demand when the load is predictable. Billed whether used or not.
   * @default 0
   */
  provisionedRcuLimit?: number;
}

export interface DatabaseProps {
  /**
   * Name of the database, unique in the folder: up to 63 lowercase letters,
   * digits and hyphens, starting with a letter. If omitted, a unique name is
   * generated from the stack, stage and logical id. A rename updates the
   * database in place.
   */
  name?: string;
  /** Description of the database. */
  description?: string;
  /**
   * The region the serverless database runs in. Changing it replaces the
   * database.
   * @default "ru-central1"
   */
  locationId?: string;
  /** Limits of the serverless database. */
  serverless?: ServerlessSettings;
  /**
   * Refuse to delete the database while set: a destroy fails until a deploy
   * turns it off.
   * @default false
   */
  deletionProtection?: boolean;
  /**
   * User-defined labels. Alchemy's ownership labels are merged in
   * automatically.
   */
  labels?: Record<string, string>;
}

export interface Database extends Resource<
  "YandexCloud.YDB.Database",
  DatabaseProps,
  {
    /** The database's id, e.g. `etnud1c0ttm5ef7kqf6f`. */
    databaseId: string;
    /** The database's name. */
    name: string;
    /** The folder the database belongs to. */
    folderId: string;
    /** The description of the database. */
    description: string;
    /** The region the database runs in. */
    locationId: string;
    /** The database's status, `RUNNING` once it serves requests. */
    status: string;
    /**
     * The YDB API endpoint, e.g.
     * `grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/b1g…/etn…`.
     */
    endpoint: string;
    /** The database path inside {@link endpoint}, e.g. `/ru-central1/b1g…/etn…`. */
    databasePath: string;
    /**
     * The Document API (DynamoDB-compatible) endpoint, e.g.
     * `https://docapi.serverless.yandexcloud.net/ru-central1/b1g…/etn…`.
     */
    documentApiEndpoint: string;
    /** Whether deletion protection is on. */
    deletionProtection: boolean;
    /** User-defined labels (Alchemy's ownership labels stripped). */
    labels: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * A serverless YDB database: pay-per-request storage with a
 * DynamoDB-compatible Document API.
 *
 * Bind it to a Cloud Function with a capability named after a YDB role
 * (`YDB.DatabaseViewer`, `YDB.DatabaseEditor`, …): the role is assigned on
 * this database only, and the function calls the Document API with its own
 * IAM token.
 *
 * The Document API refuses a call the caller's role does not allow only
 * after about 30 seconds, failing with `DocumentApiAccessDenied`. A function
 * that may hit such a refusal (a role still propagating after deploy, a call
 * made outside its capability) needs a `timeout` longer than that, or the
 * function times out before the refusal arrives.
 *
 * ### Creating a Database
 * **Example:** Serverless database with a generated name
 * ```typescript
 * const db = yield* YandexCloud.YDB.Database("Orders", {});
 * ```
 *
 * **Example:** Limits and deletion protection
 * ```typescript
 * const db = yield* YandexCloud.YDB.Database("Orders", {
 *   serverless: {
 *     storageSizeLimit: 10 * 1024 ** 3,
 *     throttlingRcuLimit: 10,
 *     enableThrottlingRcuLimit: true,
 *   },
 *   deletionProtection: true,
 * });
 * ```
 *
 * ### Document tables
 * **Example:** A table in the database
 * ```typescript
 * const table = yield* YandexCloud.YDB.Table("Orders", {
 *   documentApiEndpoint: db.documentApiEndpoint,
 *   partitionKey: "id",
 *   attributes: { id: "S" },
 * });
 * ```
 *
 * @resource
 */
export const Database = Resource<Database>("YandexCloud.YDB.Database");

/** The database did not show up after it was created. */
export class DatabaseNotResolved extends Data.TaggedError("YandexCloud.YDB.DatabaseNotResolved")<{
  readonly resourceName: string;
}> {}

/** The database did not reach `RUNNING` in time. */
export class DatabaseNotRunning extends Data.TaggedError("YandexCloud.YDB.DatabaseNotRunning")<{
  readonly databaseId: string;
  readonly status: string;
}> {}

const DEFAULT_LOCATION = "ru-central1";

/** The `database=` path of a YDB endpoint. */
const databasePathOf = (endpoint: string) => /[?&]database=([^&]+)/.exec(endpoint)?.[1] ?? "";

const toAttrs = (db: ydb.Database) => ({
  databaseId: db.id,
  name: db.name,
  folderId: db.folderId,
  description: db.description ?? "",
  locationId: db.locationId,
  status: db.status,
  endpoint: db.endpoint,
  databasePath: databasePathOf(db.endpoint),
  documentApiEndpoint: db.documentApiEndpoint,
  deletionProtection: db.deletionProtection ?? false,
  labels: stripInternalLabels(db.labels),
});

const toName = (id: string, props: { name?: string } = {}) =>
  props.name
    ? Effect.succeed(props.name)
    : createPhysicalName({ id, maxLength: 63, lowercase: true });

const getById = (databaseId: string) =>
  ydb.getDatabase({ databaseId }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findByName = (folderId: string, name: string) =>
  ydb.listDatabases.items({ folderId }).pipe(
    Stream.filter((db) => db.name === name),
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? head.value : undefined)),
  );

/** The database by its recorded id, else by its name in the folder. */
const observe = Effect.fn(function* (input: {
  databaseId?: string;
  folderId: string;
  name: string;
}) {
  if (input.databaseId !== undefined) {
    const byId = yield* getById(input.databaseId);
    if (byId !== undefined) return byId;
  }
  return yield* findByName(input.folderId, input.name);
});

/** Wait until the database leaves `PROVISIONING`/`UPDATING` and serves requests. */
const waitRunning = (databaseId: string) =>
  ydb.getDatabase({ databaseId }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (db) => db.status !== "PROVISIONING" && db.status !== "UPDATING",
      times: 30,
    }),
    Effect.flatMap((db) =>
      db.status === "RUNNING"
        ? Effect.succeed(db)
        : Effect.fail(new DatabaseNotRunning({ databaseId, status: db.status })),
    ),
  );

/**
 * Wait until the Document API serves the database: it answers 503 for up to
 * a few minutes after the database turns `RUNNING`.
 */
const waitDocumentApi = (endpoint: string) =>
  DynamoDB.listTables({ Limit: 1 }).pipe(
    Effect.retry({
      while: (error) => error._tag === "ServiceUnavailable",
      schedule: Schedule.spaced("5 seconds"),
      times: 36,
    }),
    Effect.provide(AwsCompatible.layerDocumentApi({ endpoint })),
  );

/** The int64 limits as the API sends them: decimal strings, absent when zero. */
const int64 = (value: number | undefined) => String(value ?? 0);

/** The serverless settings `news` asks for, over the observed ones. */
const desiredServerless = (
  observed: ydb.ServerlessDatabase | undefined,
  wanted: ServerlessSettings = {},
): ydb.ServerlessDatabase => ({
  ...observed,
  ...(wanted.storageSizeLimit === undefined
    ? {}
    : { storageSizeLimit: int64(wanted.storageSizeLimit) }),
  ...(wanted.throttlingRcuLimit === undefined
    ? {}
    : { throttlingRcuLimit: int64(wanted.throttlingRcuLimit) }),
  ...(wanted.provisionedRcuLimit === undefined
    ? {}
    : { provisionedRcuLimit: int64(wanted.provisionedRcuLimit) }),
  ...(wanted.enableThrottlingRcuLimit === undefined
    ? {}
    : { enableThrottlingRcuLimit: wanted.enableThrottlingRcuLimit }),
});

const sameServerless = (a: ydb.ServerlessDatabase = {}, b: ydb.ServerlessDatabase = {}) =>
  (a.storageSizeLimit ?? "0") === (b.storageSizeLimit ?? "0") &&
  (a.throttlingRcuLimit ?? "0") === (b.throttlingRcuLimit ?? "0") &&
  (a.provisionedRcuLimit ?? "0") === (b.provisionedRcuLimit ?? "0") &&
  (a.enableThrottlingRcuLimit ?? false) === (b.enableThrottlingRcuLimit ?? false);

export const DatabaseProvider = () =>
  Provider.effect(
    Database,
    Effect.gen(function* () {
      return {
        stables: ["databaseId", "folderId", "locationId"],

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return undefined;
          if ((news.locationId ?? DEFAULT_LOCATION) !== (olds.locationId ?? DEFAULT_LOCATION)) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        list: () =>
          Effect.gen(function* () {
            const { folderId } = yield* YandexCloudEnvironment.current;
            const databases = yield* ydb.listDatabases.items({ folderId }).pipe(
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
            );
            return databases.filter((db) => isAlchemyOwned(db.labels)).map(toAttrs);
          }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const { folderId } = yield* YandexCloudEnvironment.current;
          const name = output?.name ?? (yield* toName(id, olds ?? {}));
          const found = yield* observe({
            databaseId: output?.databaseId,
            folderId: output?.folderId ?? folderId,
            name,
          });
          if (found === undefined) return undefined;
          const attrs = toAttrs(found);
          return (yield* hasAlchemyLabels(id, found.labels)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news = {}, output, session }) {
          const { folderId } = yield* YandexCloudEnvironment.current;
          const name = yield* toName(id, news);
          const labels = yield* desiredLabels(id, news.labels);
          const description = news.description ?? "";
          const deletionProtection = news.deletionProtection ?? false;

          // Observe — the recorded id first, then the name in the folder.
          let db = yield* observe({
            databaseId: output?.databaseId,
            folderId: output?.folderId ?? folderId,
            name: output?.name ?? name,
          });

          // Ensure — create when missing; a concurrent create of the same
          // name surfaces as `ALREADY_EXISTS`, so re-observe.
          if (db === undefined) {
            const started = yield* ydb.createDatabase({
              folderId,
              name,
              description,
              locationId: news.locationId ?? DEFAULT_LOCATION,
              serverlessDatabase: desiredServerless(undefined, news.serverless),
              deletionProtection,
              labels,
            });
            yield* session.note(`creating serverless database ${name}`);
            yield* waitOperation(started, { timeout: "3 minutes" }).pipe(
              Effect.catchTag("YandexCloud.OperationAlreadyExists", () => Effect.void),
            );
            db = yield* findByName(folderId, name);
            if (db === undefined) {
              return yield* new DatabaseNotResolved({ resourceName: name });
            }
          }
          db = yield* waitRunning(db.id);

          // Sync — name, description, labels, protection and limits against
          // the observed database.
          const { upsert, removed } = diffLabels(labelRecord(db.labels), labels);
          const serverless = desiredServerless(db.serverlessDatabase, news.serverless);
          const mask = [
            ...(db.name !== name ? ["name"] : []),
            ...((db.description ?? "") !== description ? ["description"] : []),
            ...(upsert.length > 0 || removed.length > 0 ? ["labels"] : []),
            ...((db.deletionProtection ?? false) !== deletionProtection
              ? ["deletionProtection"]
              : []),
            ...(!sameServerless(db.serverlessDatabase, serverless) ? ["serverlessDatabase"] : []),
          ];
          if (mask.length > 0) {
            const started = yield* ydb.updateDatabase({
              databaseId: db.id,
              updateMask: mask.join(","),
              name,
              description,
              labels,
              deletionProtection,
              serverlessDatabase: serverless,
            });
            yield* waitOperation(started, { timeout: "3 minutes" });
            db = yield* waitRunning(db.id);
          }

          yield* waitDocumentApi(db.documentApiEndpoint);

          yield* session.note(db.id);
          return toAttrs(db);
        }),

        delete: Effect.fn(function* ({ output }) {
          const started = yield* ydb
            .deleteDatabase({ databaseId: output.databaseId })
            .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
          if (started !== undefined) {
            yield* waitOperation(started, { timeout: "3 minutes" }).pipe(
              Effect.catchTag("YandexCloud.OperationNotFound", () => Effect.void),
            );
          }
        }),
      };
    }),
  );
