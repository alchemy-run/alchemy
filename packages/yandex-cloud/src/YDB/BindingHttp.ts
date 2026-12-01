import * as DynamoDB from "@distilled.cloud/aws/dynamodb";
import * as AwsCompatible from "@distilled.cloud/yandex-cloud/AwsCompatible";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as YandexBindings from "../YandexBindings.ts";
import type { Database } from "./Database.ts";

/**
 * Shared scaffolding for the YDB capabilities.
 *
 * NOT exported from `index.ts`. Each capability is one YDB IAM role
 * (`ydb.viewer`, `ydb.editor`, …): its layer is a thin
 * `Layer.effect(Cap, makeDatabaseRoleBinding({ … }))` naming the role and
 * the Document API operations the role allows.
 *
 * - the deploy-time half assigns the role on the bound database only, to
 *   the host's service account (see `YandexBindings.Bind`). YDB has no
 *   per-table roles, so every table of the database is reachable;
 * - the runtime client holds one method per allowed Document API
 *   (DynamoDB-compatible) operation, sent to the database's Document API
 *   endpoint with the host's IAM token. Requests name their `TableName`.
 */

/** A Document API operation, as its `DynamoDB` export name. */
type DynamoDBName = keyof typeof DynamoDB;

/** Checks at compile time that every name is a `DynamoDB` export. */
const operations = <const T extends readonly DynamoDBName[]>(names: T) => names;

/** One operation of a database client. */
export type DatabaseOperation<Op> = Op extends (
  input: infer I,
) => Effect.Effect<infer A, infer E, infer _R>
  ? (request: Omit<I, "region">) => Effect.Effect<A, E, RuntimeContext>
  : never;

/** A client with one method per operation in `K`. */
export type DatabaseClient<K extends OperationName> = {
  readonly [N in K]: DatabaseOperation<(typeof DynamoDB)[N]>;
};

// Table metadata: everything ydb.auditor may see, never data.
const METADATA = operations(["listTables", "describeTable", "describeTimeToLive"]);

// Data reads ydb.viewer adds.
const DATA_READ = operations(["getItem", "batchGetItem", "query", "scan", "transactGetItems"]);

// Data writes and schema changes ydb.editor adds.
const WRITE = operations([
  "putItem",
  "updateItem",
  "deleteItem",
  "batchWriteItem",
  "transactWriteItems",
  "createTable",
  "updateTable",
  "deleteTable",
  "updateTimeToLive",
]);

/** The Document API operations each YDB role allows on a database. */
export const ROLE_OPERATIONS = {
  /** `ydb.auditor`: table metadata, no data. */
  auditor: [...METADATA],
  /** `ydb.viewer`: auditor, plus read data. */
  viewer: [...METADATA, ...DATA_READ],
  /** `ydb.editor`: viewer, plus write data and create, change and drop tables. */
  editor: [...METADATA, ...DATA_READ, ...WRITE],
  /**
   * `ydb.admin`: everything editor does. It also manages the database's
   * access bindings, which go through the control plane, not the Document API.
   */
  admin: [...METADATA, ...DATA_READ, ...WRITE],
} as const;

export type RoleOperations = typeof ROLE_OPERATIONS;

/** Every operation some role allows. */
export type OperationName = RoleOperations[keyof RoleOperations][number];

/** What a resolved operation fails with: one of the operation's tagged errors. */
type OperationError = { readonly _tag: string };

/** A Document API operation with its services captured. */
type ResolvedOperation = (
  endpoint: string,
  input: object,
) => Effect.Effect<unknown, OperationError>;

/** A `DynamoDB` operation by name, typed by what every operation shares. */
const documentOperation = (name: OperationName) =>
  (
    DynamoDB as unknown as Record<
      OperationName,
      (input: object) => Effect.Effect<unknown, OperationError, never>
    >
  )[name];

/**
 * Build a capability's layer effect: assign `roleId` on the bound database
 * and return a client with `operations`.
 */
export const makeDatabaseRoleBinding = <const K extends OperationName>(options: {
  /** Fully-qualified binding tag, e.g. `YandexCloud.YDB.DatabaseEditor`. */
  tag: string;
  /** The YDB role, e.g. `ydb.editor`. */
  roleId: string;
  /** The Document API operations the role allows. */
  operations: readonly K[];
}) =>
  Effect.gen(function* () {
    const bind = yield* YandexBindings.Bind;
    // Resolve every operation once, with the host's credentials.
    const resolved = {} as Record<K, ResolvedOperation>;
    for (const name of options.operations) {
      const operation = documentOperation(name);
      const run = yield* YandexBindings.withCredentials(
        ({ endpoint, input }: { endpoint: string; input: object }) =>
          operation(input).pipe(Effect.provide(AwsCompatible.layerDocumentApi({ endpoint }))),
      );
      resolved[name] = (endpoint, input) => run({ endpoint, input });
    }
    return Effect.fn(function* (database: Database) {
      const endpoint = yield* database.documentApiEndpoint;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`${options.tag}(${database})`({
          accessBindings: [
            {
              roleId: options.roleId,
              resource: { type: "ydb.database", id: database.databaseId },
            },
          ],
        });
      }
      const client = {} as Record<K, (request: object) => Effect.Effect<unknown, OperationError>>;
      for (const name of options.operations) {
        client[name] = (request: object) =>
          Effect.flatMap(endpoint, (url) => resolved[name](url, request));
      }
      return client as unknown as DatabaseClient<K>;
    });
  });
