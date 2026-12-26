/**
 * Pi Durable's storage on Postgres: Pi's own `SqliteStorage`, ported. The
 * tables hold the current records (a task is one row, updated in place), so
 * an instance that starts reads what is current and nothing replays.
 *
 * Every instance on a cluster shares one set of tables, so every row names
 * its `object`, and a commit holds the object's lock in Postgres: one
 * object's commits run one at a time across runners.
 */
import type { Context } from "@earendil-works/chord/context";
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  type CommitResult,
  type ConversationId,
  type ConversationQuery,
  type ConversationRecord,
  type Cursor,
  type DocumentAddress,
  type DocumentContent,
  type DocumentCopySource,
  type DocumentCreate,
  type DocumentId,
  type DocumentPoint,
  type DocumentQuery,
  type DocumentRecord,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Id,
  type JsonObject,
  type Page,
  type Seq,
  type Storage,
  StorageRequestError,
  type StorageWrite,
  type StoredDocument,
  type SubmissionId,
  type SubmissionQuery,
  type SubmissionRecord,
  type TaskId,
  type TaskQuery,
  type TaskRecord,
} from "@earendil-works/pi-durable";
import { messageOf } from "alchemy/Util/error";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { PiError } from "../Errors.ts";

type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;
type Order = "ascending" | "descending";
type Param = string | number | null;

/** One of Pi's own checks refused a batch or a read: Pi's error, not the database's. */
class Refused extends Data.TaggedError("Refused")<{ readonly error: unknown }> {}

const refuse = (error: unknown) => Effect.fail(new Refused({ error }));

/** Run a check that throws Pi's errors. */
const check = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (error) => new Refused({ error }) });

const id = <I extends Id<string>>(value: number | string) => Number(value) as I;
const seqOf = (value: number | string) => Number(value) as Seq;

const encodeJson = (value: unknown) => JSON.stringify(value);
const parseJson = <T>(value: string) => JSON.parse(value) as T;
// Keep the JSON encoding of existing Postgres indexes across Pi's SQLite v3 migration.
const encodeIndexed = (value: string) => JSON.stringify(value);

/** Pi's `scanStart`: a cursor continues in the order it was made with. */
const scanStart = (requested: Order | undefined, cursor: Cursor | undefined, fallback: Order) => {
  if (requested !== undefined && requested !== "ascending" && requested !== "descending") {
    throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
  }
  if (cursor === undefined) return { order: requested ?? fallback, after: undefined };
  const { after, order: stored } = cursor as { after?: unknown; order?: unknown };
  if (typeof after !== "number" || !Number.isSafeInteger(after)) {
    throw new StorageRequestError("Invalid storage cursor");
  }
  if (stored !== undefined && stored !== "ascending" && stored !== "descending") {
    throw new StorageRequestError("Invalid storage cursor");
  }
  const order = (stored as Order | undefined) ?? fallback;
  if (requested !== undefined && requested !== order) {
    throw new StorageRequestError(
      `The cursor continues a ${order} scan; the query asks for ${requested}`,
    );
  }
  return { order, after };
};

const cursorId = (cursor: Cursor | undefined) => {
  const after = (cursor as { after?: unknown } | undefined)?.after;
  if (after === undefined) return undefined;
  if (typeof after !== "number" || !Number.isSafeInteger(after)) {
    throw new StorageRequestError("Invalid storage cursor");
  }
  return after;
};

const page = <T extends { readonly id: number }>(
  values: ReadonlyArray<T>,
  limit: number,
  order: Order = "ascending",
): Page<T, Cursor> => {
  const items = values.slice(0, limit);
  if (values.length <= limit) return { items } as Page<T, Cursor>;
  return { items, next: { after: items.at(-1)!.id, order } } as Page<T, Cursor>;
};

const scanSql = (start: { order: Order; after: number | undefined }) =>
  start.order === "ascending"
    ? { clause: "id > ?", param: start.after ?? -1, direction: "ASC" }
    : { clause: "id < ?", param: start.after ?? Number.MAX_SAFE_INTEGER, direction: "DESC" };

type Scope = DocumentRecord["scope"];

const scopeColumns = (scope: Scope) => {
  switch (scope.kind) {
    case "session":
      return { scopeKind: "session", ownerId: 0 };
    case "conversation":
      return { scopeKind: "conversation", ownerId: scope.conversationId as number };
    case "task":
      return { scopeKind: "task", ownerId: scope.taskId as number };
  }
};

const addressParts = (address: DocumentAddress) => ({
  kind: encodeIndexed(address.kind),
  ...scopeColumns(address.scope),
  family: address.key === undefined ? 0 : 1,
  keyValue: encodeIndexed(address.key ?? ""),
});

const addressKey = (address: DocumentAddress) => {
  const parts = addressParts(address);
  return JSON.stringify([parts.kind, parts.scopeKind, parts.ownerId, parts.family, parts.keyValue]);
};

const isAliveAt = (record: DocumentRecord, at: DocumentPoint) =>
  at === "current"
    ? record.retiredAt === undefined
    : record.createdAt <= at && (record.retiredAt === undefined || at < record.retiredAt);

const isCurrentOnly = (record: DocumentRecord) =>
  record.scope.kind !== "conversation" || record.history === "latest";

const writeId = (write: StorageWrite): number | undefined => {
  switch (write.type) {
    case "conversation":
    case "entry":
    case "task":
    case "submission":
      return write.value.id;
    case "document.create":
    case "document.copy":
      return write.record.id;
    case "document.change":
    case "document.retire":
      return undefined;
  }
};

interface DocumentAction {
  create?: DocumentCreate;
  content?: DocumentContent;
  copy?: DocumentCopySource;
  retire: boolean;
}

/** Postgres identifiers a prefix may start the tables' names with. */
const PREFIX = /^[a-z_][a-z0-9_]*$/;

const tablesOf = (prefix: string) => ({
  metadata: `${prefix}metadata`,
  recordIds: `${prefix}record_ids`,
  conversations: `${prefix}conversations`,
  entries: `${prefix}entries`,
  tasks: `${prefix}tasks`,
  submissions: `${prefix}submissions`,
  documents: `${prefix}documents`,
  documentRevisions: `${prefix}document_revisions`,
});

type Tables = ReturnType<typeof tablesOf>;

/**
 * The tables, as Pi's SQLite storage has them, each keyed by object first.
 * Strings are compared byte by byte (`COLLATE "C"`), as in SQLite.
 */
const schema = (t: Tables) => [
  `CREATE TABLE IF NOT EXISTS ${t.metadata} (
    object TEXT COLLATE "C" PRIMARY KEY,
    next_id BIGINT NOT NULL,
    next_seq BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ${t.recordIds} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    record_type TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE TABLE IF NOT EXISTS ${t.conversations} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    owner_conversation_id BIGINT,
    owner_task_id BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE INDEX IF NOT EXISTS ${t.conversations}_by_owner_conversation ON ${t.conversations} (object, owner_conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${t.conversations}_by_owner_task ON ${t.conversations} (object, owner_task_id, id)`,
  `CREATE TABLE IF NOT EXISTS ${t.entries} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    head BIGINT,
    commit_seq BIGINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE INDEX IF NOT EXISTS ${t.entries}_by_conversation ON ${t.entries} (object, conversation_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS ${t.entries}_heads_by_conversation ON ${t.entries} (object, conversation_id, id DESC) WHERE head IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS ${t.tasks} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    kind TEXT COLLATE "C" NOT NULL,
    status TEXT NOT NULL,
    abort_requested SMALLINT NOT NULL,
    background SMALLINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE INDEX IF NOT EXISTS ${t.tasks}_by_status ON ${t.tasks} (object, status, id)`,
  `CREATE INDEX IF NOT EXISTS ${t.tasks}_by_conversation ON ${t.tasks} (object, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${t.tasks}_by_kind ON ${t.tasks} (object, kind, id)`,
  `CREATE TABLE IF NOT EXISTS ${t.submissions} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    request_id TEXT COLLATE "C",
    status TEXT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE INDEX IF NOT EXISTS ${t.submissions}_by_request ON ${t.submissions} (object, conversation_id, request_id)`,
  `CREATE INDEX IF NOT EXISTS ${t.submissions}_by_conversation ON ${t.submissions} (object, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS ${t.submissions}_by_status ON ${t.submissions} (object, status, id)`,
  `CREATE TABLE IF NOT EXISTS ${t.documents} (
    object TEXT COLLATE "C" NOT NULL,
    id BIGINT NOT NULL,
    kind TEXT COLLATE "C" NOT NULL,
    family SMALLINT NOT NULL,
    key_value TEXT COLLATE "C" NOT NULL,
    scope_kind TEXT NOT NULL,
    owner_id BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    retired_at BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (object, id)
  )`,
  `CREATE INDEX IF NOT EXISTS ${t.documents}_by_address ON ${t.documents} (object, kind, scope_kind, owner_id, family, key_value, created_at DESC, retired_at)`,
  `CREATE INDEX IF NOT EXISTS ${t.documents}_by_scope ON ${t.documents} (object, scope_kind, owner_id, id)`,
  `CREATE TABLE IF NOT EXISTS ${t.documentRevisions} (
    object TEXT COLLATE "C" NOT NULL,
    document_id BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    kind TEXT NOT NULL,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (object, document_id, seq)
  )`,
];

/** Each client's migrated prefixes: a runner migrates once, however many instances it runs. */
const migrated = new WeakMap<SqlClient, Map<string, Promise<void>>>();

const migrate = (sql: SqlClient, tables: Tables) => {
  let byPrefix = migrated.get(sql);
  if (byPrefix === undefined) migrated.set(sql, (byPrefix = new Map()));
  let done = byPrefix.get(tables.metadata);
  if (done === undefined) {
    done = Effect.runPromise(
      Effect.gen(function* () {
        // Every table exists: no DDL, which would lock the tables other runners use.
        const [present] = yield* sql.unsafe<{ present: boolean }>(
          `SELECT to_regclass($1) IS NOT NULL AS present`,
          [tables.documentRevisions],
        );
        if (present?.present) return;
        // Runners start together: one at a time, the others wait on the lock.
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql.unsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, [tables.metadata]);
            for (const statement of schema(tables)) yield* sql.unsafe(statement);
          }),
        );
      }),
    );
    // A failed migration is tried again by the next instance.
    done.catch(() => byPrefix.delete(tables.metadata));
    byPrefix.set(tables.metadata, done);
  }
  return done;
};

/** Reject with Pi's error when one of its checks refused, else with the database's. */
const toPromise = <A>(effect: Effect.Effect<A, Refused | SqlError>): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) => {
    if (Exit.isSuccess(exit)) return exit.value;
    const error = Cause.squash(exit.cause);
    return Promise.reject(
      typeof error === "object" && error !== null && "_tag" in error && error._tag === "Refused"
        ? (error as Refused).error
        : error,
    );
  });

/** Pi Durable's storage over one object's rows of a cluster's Postgres. */
export class PostgresStorage implements Storage {
  readonly #sql: SqlClient;
  readonly #object: string;
  readonly #t: Tables;
  #nextId: number;
  #closed = false;
  #closing: Promise<void> | undefined;
  #running = 0;
  #drained: (() => void) | undefined;

  private constructor(sql: SqlClient, object: string, tables: Tables, nextId: number) {
    this.#sql = sql;
    this.#object = object;
    this.#t = tables;
    this.#nextId = nextId;
  }

  /**
   * Open `object`'s storage in tables named `<prefix><table>`: creates the
   * tables a cluster doesn't have yet, and the object's metadata row.
   */
  static async open(sql: SqlClient, object: string, prefix: string): Promise<PostgresStorage> {
    if (!PREFIX.test(prefix)) {
      throw new StorageRequestError(`Invalid table prefix for Postgres: ${prefix}`);
    }
    const tables = tablesOf(prefix);
    await migrate(sql, tables);
    const nextId = await Effect.runPromise(
      Effect.gen(function* () {
        yield* sql.unsafe(
          `INSERT INTO ${tables.metadata} (object, next_id, next_seq) VALUES ($1, 2, 1) ON CONFLICT (object) DO NOTHING`,
          [object],
        );
        const [row] = yield* sql.unsafe<{ next_id: string }>(
          `SELECT next_id FROM ${tables.metadata} WHERE object = $1`,
          [object],
        );
        return Number(row!.next_id);
      }),
    );
    return new PostgresStorage(sql, object, tables, nextId);
  }

  /** Run one statement; `?` are its parameters after the object's. */
  #query<T extends object>(query: string, ...params: ReadonlyArray<Param>) {
    let index = 1;
    return this.#sql.unsafe<T>(
      query.replace(/\?/g, () => `$${++index}`),
      [this.#object, ...params],
    );
  }

  #one<T extends object>(query: string, ...params: ReadonlyArray<Param>) {
    return Effect.map(this.#query<T>(query, ...params), (rows) => rows[0] as T | undefined);
  }

  /**
   * Commit `batches` in one transaction holding the object's lock, each with
   * its own seq. Each batch is checked before it writes anything, against
   * the state the earlier ones left; the first one refused ends the call,
   * and the transaction commits the ones before it.
   */
  commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
    _context: Context,
  ): Promise<CommitResult> {
    return this.#track(async () => {
      let candidateNextId = this.#nextId;
      const { seqs, refused } = await toPromise(
        this.#sql.withTransaction(
          Effect.gen({ self: this }, function* () {
            // Its own lock, not the one the object's key-value storage takes.
            yield* this.#query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 1))`);
            const metadata = yield* this.#one<{ next_id: string; next_seq: string }>(
              `SELECT next_id, next_seq FROM ${this.#t.metadata} WHERE object = $1 FOR UPDATE`,
            );
            let next = Number(metadata!.next_seq);
            const seqs: Array<Seq> = [];
            let refused: { readonly error: unknown } | undefined;
            for (const writes of batches) {
              const checked = yield* Effect.result(this.#checkBatch(writes));
              // Only Pi's own checks refuse a batch; the database's failures fail the call.
              if (checked._tag === "Failure") {
                if (checked.failure._tag !== "Refused") return yield* checked.failure;
                refused = { error: checked.failure.error };
                break;
              }
              const seq = seqOf(next++);
              for (const write of writes) yield* this.#applyTableWrite(write, seq);
              yield* this.#applyDocumentActions(checked.success, seq);
              seqs.push(seq);
              candidateNextId = Math.max(candidateNextId, this.#candidateNextId(writes));
            }
            if (seqs.length > 0) {
              yield* this.#query(
                `UPDATE ${this.#t.metadata} SET next_id = ?, next_seq = ? WHERE object = $1`,
                Math.max(Number(metadata!.next_id), candidateNextId),
                next,
              );
            }
            return { seqs, refused };
          }),
        ),
      );
      this.#nextId = Math.max(this.#nextId, candidateNextId);
      // The transaction committed: the stored batches are durable.
      for (const [index, seq] of seqs.entries()) receive(index, seq);
      return refused === undefined
        ? { kind: "stored", stored: seqs.length }
        : { kind: "refused", stored: seqs.length, refused: refused.error };
    });
  }

  /** Pi's own checks of one batch, copies resolved, before it writes anything. */
  #checkBatch(
    writes: readonly StorageWrite[],
  ): Effect.Effect<Map<number, DocumentAction>, Refused | SqlError> {
    return Effect.gen({ self: this }, function* () {
      const actions = yield* check(() => this.#prepareDocumentActions(writes));
      yield* this.#checkGlobalIds(writes);
      yield* this.#checkDocumentActions(actions);
      yield* this.#resolveCopies(actions);
      return actions;
    });
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    this.#assertOpen();
    if (!Number.isSafeInteger(this.#nextId)) throw new Error("ID space is exhausted");
    return id<I>(this.#nextId++);
  }

  conversation(conversationId: ConversationId, _context: Context) {
    return this.#read(this.#conversation(conversationId));
  }

  scanConversations(
    query: ConversationQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<ConversationRecord, Cursor>> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const start = yield* check(() => scanStart(query.order, cursor, "ascending"));
        const scan = scanSql(start);
        const clauses = [scan.clause];
        const params: Array<Param> = [scan.param];
        if (query.ownerConversationId !== undefined) {
          clauses.push("owner_conversation_id = ?");
          params.push(query.ownerConversationId);
        }
        if (query.ownerTaskId !== undefined) {
          clauses.push("owner_task_id = ?");
          params.push(query.ownerTaskId);
        }
        const rows = yield* this.#query<{ record: string }>(
          `SELECT record FROM ${this.#t.conversations} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id ${scan.direction} LIMIT ?`,
          ...params,
          limit + 1,
        );
        return page(
          rows.map((row) => parseJson<ConversationRecord>(row.record)),
          limit,
          start.order,
        );
      }),
    );
  }

  entry(
    id: EntryId,
    context: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  entry(
    conversationId: ConversationId,
    id: EntryId,
    context: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  entry(
    idOrConversationId: number,
    idOrContext: unknown,
    context?: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const entryId =
          context === undefined
            ? idOrConversationId
            : typeof idOrContext === "number"
              ? idOrContext
              : undefined;
        if (entryId === undefined) {
          return yield* refuse(new StorageRequestError("Storage.entry() requires an entry ID"));
        }
        let conversation: ConversationRecord | undefined;
        if (context !== undefined) {
          conversation = yield* this.#conversation(idOrConversationId as ConversationId);
          if (conversation === undefined) {
            return yield* refuse(
              new StorageRequestError(`Unknown conversation: ${idOrConversationId}`),
            );
          }
        }
        const row = yield* this.#one<{ record: string; commit_seq: string }>(
          `SELECT record, commit_seq FROM ${this.#t.entries} WHERE object = $1 AND id = ?`,
          entryId,
        );
        if (row === undefined) return undefined;
        const entry = parseJson<EntryRecord>(row.record);
        if (conversation !== undefined) {
          let upper = Number.POSITIVE_INFINITY;
          while (conversation.id !== entry.conversationId) {
            if (conversation.parent === undefined) return undefined;
            upper = Math.min(upper, conversation.parent.at);
            conversation = (yield* this.#conversation(conversation.parent.conversationId))!;
          }
          if (entry.id > upper) return undefined;
        }
        return { entry, commitSeq: seqOf(row.commit_seq) };
      }),
    );
  }

  findLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
    _context: Context,
  ): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        let conversation = yield* this.#conversation(conversationId);
        if (conversation === undefined) {
          return yield* refuse(new StorageRequestError(`Unknown conversation: ${conversationId}`));
        }
        let upper: number | undefined = atOrBeforeEntryId;
        while (true) {
          const row =
            upper === undefined
              ? yield* this.#one<{ record: string }>(
                  `SELECT record FROM ${this.#t.entries} WHERE object = $1 AND conversation_id = ? AND head IS NOT NULL ORDER BY id DESC LIMIT 1`,
                  conversation.id,
                )
              : yield* this.#one<{ record: string }>(
                  `SELECT record FROM ${this.#t.entries} WHERE object = $1 AND conversation_id = ? AND head IS NOT NULL AND id <= ? ORDER BY id DESC LIMIT 1`,
                  conversation.id,
                  upper,
                );
          if (row !== undefined) {
            return parseJson<EntryRecord & { readonly head: EntryId }>(row.record);
          }
          if (conversation.parent === undefined) return undefined;
          upper =
            upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
          conversation = (yield* this.#conversation(conversation.parent.conversationId))!;
        }
      }),
    );
  }

  scanEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<EntryRecord, Cursor>> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const { order, after } = yield* check(() => scanStart(query.order, cursor, "descending"));
        if (order === "ascending") return yield* this.#entriesAscending(query, limit, after);
        let conversation = yield* this.#conversation(query.conversationId);
        if (conversation === undefined) {
          return yield* refuse(
            new StorageRequestError(`Unknown conversation: ${query.conversationId}`),
          );
        }
        let upper: number | undefined = query.maxEntryId;
        if (after !== undefined) upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1);
        const values: Array<EntryRecord> = [];
        while (true) {
          const clauses = ["conversation_id = ?"];
          const params: Array<Param> = [conversation.id];
          if (query.minEntryId !== undefined) {
            clauses.push("id >= ?");
            params.push(query.minEntryId);
          }
          if (upper !== undefined) {
            clauses.push("id <= ?");
            params.push(upper);
          }
          const rows = yield* this.#query<{ record: string }>(
            `SELECT record FROM ${this.#t.entries} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id DESC LIMIT ?`,
            ...params,
            limit + 1 - values.length,
          );
          values.push(...rows.map((row) => parseJson<EntryRecord>(row.record)));
          if (values.length > limit || conversation.parent === undefined) break;
          upper =
            upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
          if (query.minEntryId !== undefined && upper < query.minEntryId) break;
          conversation = (yield* this.#conversation(conversation.parent.conversationId))!;
        }
        return page(values, limit, "descending");
      }),
    );
  }

  /** Oldest first: the fork chain's segments from the root conversation forward, each up to its fork point. */
  #entriesAscending(query: EntryQuery, limit: number, after: number | undefined) {
    return Effect.gen({ self: this }, function* () {
      const segments: Array<{ conversationId: number; upper: number | undefined }> = [];
      let conversation = yield* this.#conversation(query.conversationId);
      if (conversation === undefined) {
        return yield* refuse(
          new StorageRequestError(`Unknown conversation: ${query.conversationId}`),
        );
      }
      let upper: number | undefined = query.maxEntryId;
      while (true) {
        segments.push({ conversationId: conversation.id, upper });
        if (conversation.parent === undefined) break;
        upper =
          upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
        if (query.minEntryId !== undefined && upper < query.minEntryId) break;
        conversation = (yield* this.#conversation(conversation.parent.conversationId))!;
      }
      let lower: number | undefined = query.minEntryId;
      if (after !== undefined) lower = Math.max(lower ?? after + 1, after + 1);
      const values: Array<EntryRecord> = [];
      for (const segment of segments.reverse()) {
        const clauses = ["conversation_id = ?"];
        const params: Array<Param> = [segment.conversationId];
        if (lower !== undefined) {
          clauses.push("id >= ?");
          params.push(lower);
        }
        if (segment.upper !== undefined) {
          clauses.push("id <= ?");
          params.push(segment.upper);
        }
        const rows = yield* this.#query<{ record: string }>(
          `SELECT record FROM ${this.#t.entries} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id ASC LIMIT ?`,
          ...params,
          limit + 1 - values.length,
        );
        values.push(...rows.map((row) => parseJson<EntryRecord>(row.record)));
        if (values.length > limit) break;
      }
      return page(values, limit, "ascending");
    });
  }

  task(taskId: TaskId, _context: Context): Promise<StoredTask | undefined> {
    return this.#read(
      Effect.map(
        this.#one<{ record: string }>(
          `SELECT record FROM ${this.#t.tasks} WHERE object = $1 AND id = ?`,
          taskId,
        ),
        (row) => (row === undefined ? undefined : parseJson<StoredTask>(row.record)),
      ),
    );
  }

  scanTasks(
    query: TaskQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<StoredTask, Cursor>> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const start = yield* check(() => scanStart(query.order, cursor, "ascending"));
        const scan = scanSql(start);
        const clauses = [scan.clause];
        const params: Array<Param> = [scan.param];
        if (query.conversationId !== undefined) {
          clauses.push("conversation_id = ?");
          params.push(query.conversationId);
        }
        if (query.kind !== undefined) {
          clauses.push("kind = ?");
          params.push(encodeIndexed(query.kind));
        }
        if (query.status !== undefined) {
          clauses.push("status = ?");
          params.push(query.status);
        }
        if (query.abortRequested !== undefined) {
          clauses.push("abort_requested = ?");
          params.push(query.abortRequested ? 1 : 0);
        }
        if (query.background !== undefined) {
          clauses.push("background = ?");
          params.push(query.background ? 1 : 0);
        }
        const rows = yield* this.#query<{ record: string }>(
          `SELECT record FROM ${this.#t.tasks} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id ${scan.direction} LIMIT ?`,
          ...params,
          limit + 1,
        );
        return page(
          rows.map((row) => parseJson<StoredTask>(row.record)),
          limit,
          start.order,
        );
      }),
    );
  }

  submission(submissionId: SubmissionId, _context: Context): Promise<SubmissionRecord | undefined> {
    return this.#read(
      Effect.map(
        this.#one<{ record: string }>(
          `SELECT record FROM ${this.#t.submissions} WHERE object = $1 AND id = ?`,
          submissionId,
        ),
        (row) => (row === undefined ? undefined : parseJson<SubmissionRecord>(row.record)),
      ),
    );
  }

  scanSubmissions(
    query: SubmissionQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<SubmissionRecord, Cursor>> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const start = yield* check(() => scanStart(query.order, cursor, "ascending"));
        const scan = scanSql(start);
        const clauses = [scan.clause];
        const params: Array<Param> = [scan.param];
        if (query.conversationId !== undefined) {
          clauses.push("conversation_id = ?");
          params.push(query.conversationId);
        }
        if (query.status !== undefined) {
          clauses.push("status = ?");
          params.push(query.status);
        }
        const rows = yield* this.#query<{ record: string }>(
          `SELECT record FROM ${this.#t.submissions} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id ${scan.direction} LIMIT ?`,
          ...params,
          limit + 1,
        );
        return page(
          rows.map((row) => parseJson<SubmissionRecord>(row.record)),
          limit,
          start.order,
        );
      }),
    );
  }

  submissionByRequest(
    conversationId: ConversationId,
    requestId: string,
    _context: Context,
  ): Promise<SubmissionRecord | undefined> {
    return this.#read(
      Effect.map(
        this.#one<{ record: string }>(
          `SELECT record FROM ${this.#t.submissions} WHERE object = $1 AND conversation_id = ? AND request_id = ?`,
          conversationId,
          encodeIndexed(requestId),
        ),
        (row) => (row === undefined ? undefined : parseJson<SubmissionRecord>(row.record)),
      ),
    );
  }

  findDocument(
    address: DocumentAddress,
    at: DocumentPoint,
    _context: Context,
  ): Promise<DocumentRecord | undefined> {
    const parts = addressParts(address);
    const where = `object = $1 AND kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ?`;
    const params: Array<Param> = [
      parts.kind,
      parts.scopeKind,
      parts.ownerId,
      parts.family,
      parts.keyValue,
    ];
    const query =
      at === "current"
        ? `SELECT record FROM ${this.#t.documents} WHERE ${where} AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`
        : `SELECT record FROM ${this.#t.documents} WHERE ${where} AND created_at <= ? AND (retired_at IS NULL OR retired_at > ?) ORDER BY created_at DESC LIMIT 1`;
    if (at !== "current") params.push(at, at);
    return this.#read(
      Effect.map(this.#one<{ record: string }>(query, ...params), (row) =>
        row === undefined ? undefined : parseJson<DocumentRecord>(row.record),
      ),
    );
  }

  document(
    documentId: DocumentId,
    at: DocumentPoint,
    _context: Context,
  ): Promise<StoredDocument | undefined> {
    // The record and its revisions must be one committed state: a commit between them can replace the base.
    return this.#read(this.#sql.withTransaction(this.#materializeDocument(documentId, at)));
  }

  scanDocuments(
    query: DocumentQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<DocumentRecord, Cursor>> {
    return this.#read(
      Effect.gen({ self: this }, function* () {
        const scope = scopeColumns(query.scope);
        const clauses = ["scope_kind = ?", "owner_id = ?", "id > ?"];
        const params: Array<Param> = [
          scope.scopeKind,
          scope.ownerId,
          (yield* check(() => cursorId(cursor))) ?? -1,
        ];
        if (query.kind !== undefined) {
          clauses.push("kind = ?");
          params.push(encodeIndexed(query.kind));
        }
        if (query.at === "current") {
          clauses.push("retired_at IS NULL");
        } else {
          clauses.push("created_at <= ?", "(retired_at IS NULL OR retired_at > ?)");
          params.push(query.at, query.at);
        }
        const rows = yield* this.#query<{ record: string }>(
          `SELECT record FROM ${this.#t.documents} WHERE object = $1 AND ${clauses.join(" AND ")} ORDER BY id LIMIT ?`,
          ...params,
          limit + 1,
        );
        return page(
          rows.map((row) => parseJson<DocumentRecord>(row.record)),
          limit,
        );
      }),
    );
  }

  /**
   * Remove a conversation's rows, with the conversations its tasks own, in
   * one transaction holding the object's lock: Pi's own storage only
   * appends. One that another conversation was forked from is refused.
   */
  remove(conversationId: number): Effect.Effect<void, PiError> {
    const sql = this.#sql;
    const t = this.#t;
    const object = this.#object;
    return sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql.unsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1, 1))`, [object]);
          // The conversation, and every conversation a task of one of them owns.
          const doomed = (yield* sql.unsafe<{ id: string }>(
            `WITH RECURSIVE doomed(id) AS (
              SELECT id FROM ${t.conversations} WHERE object = $1 AND id = $2
              UNION
              SELECT owned.id FROM ${t.conversations} AS owned
                JOIN doomed ON owned.owner_conversation_id = doomed.id
                WHERE owned.object = $1
            ) SELECT id FROM doomed`,
            [object, conversationId],
          )).map((row) => Number(row.id));
          const parents = yield* sql.unsafe<{ id: string; parent: string }>(
            `SELECT id, record::jsonb #>> '{parent,conversationId}' AS parent
              FROM ${t.conversations}
              WHERE object = $1 AND record::jsonb #>> '{parent,conversationId}' IS NOT NULL`,
            [object],
          );
          for (const { id, parent } of parents) {
            if (doomed.includes(Number(parent)) && !doomed.includes(Number(id))) {
              return new PiError({
                message: `Conversation ${parent} cannot be removed: conversation ${id} was forked from it and reads its entries.`,
              });
            }
          }
          for (const id of doomed) {
            // A document belongs to a conversation, or to one of its tasks.
            const documents = `SELECT id FROM ${t.documents}
              WHERE object = $1 AND ((scope_kind = 'conversation' AND owner_id = $2)
                OR (scope_kind = 'task' AND owner_id IN (
                  SELECT id FROM ${t.tasks} WHERE object = $1 AND conversation_id = $2)))`;
            const params = [object, id];
            yield* sql.unsafe(
              `DELETE FROM ${t.documentRevisions} WHERE object = $1 AND document_id IN (${documents})`,
              params,
            );
            // Every record's id is also claimed in one table of its own.
            yield* sql.unsafe(
              `DELETE FROM ${t.recordIds} WHERE object = $1 AND (id = $2
                OR id IN (${documents})
                OR id IN (SELECT id FROM ${t.entries} WHERE object = $1 AND conversation_id = $2)
                OR id IN (SELECT id FROM ${t.tasks} WHERE object = $1 AND conversation_id = $2)
                OR id IN (SELECT id FROM ${t.submissions} WHERE object = $1 AND conversation_id = $2))`,
              params,
            );
            yield* sql.unsafe(
              `DELETE FROM ${t.documents} WHERE object = $1 AND id IN (${documents})`,
              params,
            );
            for (const table of [t.entries, t.submissions, t.tasks]) {
              yield* sql.unsafe(
                `DELETE FROM ${table} WHERE object = $1 AND conversation_id = $2`,
                params,
              );
            }
            yield* sql.unsafe(
              `DELETE FROM ${t.conversations} WHERE object = $1 AND id = $2`,
              params,
            );
          }
          return undefined;
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new PiError({ message: `Removing a conversation: ${messageOf(cause)}`, cause }),
        ),
        Effect.flatMap((refused) => (refused === undefined ? Effect.void : Effect.fail(refused))),
      );
  }

  /** Refuses new calls, then waits for the ones underway. The cluster's pool stays open. */
  close(_context: Context): Promise<void> {
    if (this.#closing === undefined) {
      this.#closed = true;
      this.#closing =
        this.#running === 0
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              this.#drained = resolve;
            });
    }
    return this.#closing;
  }

  #assertOpen() {
    if (this.#closed) throw new Error("PostgresStorage is closed");
  }

  /** Run a call that close waits for. */
  async #track<A>(run: () => Promise<A>): Promise<A> {
    this.#assertOpen();
    this.#running++;
    try {
      return await run();
    } finally {
      if (--this.#running === 0) this.#drained?.();
    }
  }

  #read<A>(effect: Effect.Effect<A, Refused | SqlError>): Promise<A> {
    return this.#track(() => toPromise(effect));
  }

  #conversation(conversationId: ConversationId | number) {
    return Effect.map(
      this.#one<{ record: string }>(
        `SELECT record FROM ${this.#t.conversations} WHERE object = $1 AND id = ?`,
        conversationId,
      ),
      (row) => (row === undefined ? undefined : parseJson<ConversationRecord>(row.record)),
    );
  }

  #materializeDocument(
    documentId: DocumentId | number,
    at: DocumentPoint,
  ): Effect.Effect<StoredDocument | undefined, Refused | SqlError> {
    return Effect.gen({ self: this }, function* () {
      const row = yield* this.#one<{ record: string }>(
        `SELECT record FROM ${this.#t.documents} WHERE object = $1 AND id = ?`,
        documentId,
      );
      if (row === undefined) return undefined;
      const record = parseJson<DocumentRecord>(row.record);
      if (at !== "current" && isCurrentOnly(record)) {
        return yield* refuse(
          new StorageRequestError(`Document ${documentId} does not retain historical content`),
        );
      }
      if (!isAliveAt(record, at)) return undefined;
      const upper = at === "current" ? Number.MAX_SAFE_INTEGER : at;
      const base = yield* this.#one<{ seq: string; version: number; content: string }>(
        `SELECT seq, version, content FROM ${this.#t.documentRevisions}
          WHERE object = $1 AND document_id = ? AND kind = 'base' AND seq <= ? ORDER BY seq DESC LIMIT 1`,
        documentId,
        upper,
      );
      if (base === undefined) {
        return yield* refuse(new Error(`Document ${documentId} is missing a required base`));
      }
      let value = parseJson<JsonObject>(base.content);
      const tail = yield* this.#query<{ kind: string; version: number; content: string }>(
        `SELECT kind, version, content FROM ${this.#t.documentRevisions}
          WHERE object = $1 AND document_id = ? AND seq > ? AND seq <= ? ORDER BY seq`,
        documentId,
        Number(base.seq),
        upper,
      );
      for (const revision of tail) {
        if (revision.kind !== "delta" || revision.version !== base.version) {
          return yield* refuse(
            new Error(`Document ${documentId} crosses a stored version boundary without a base`),
          );
        }
        value = yield* check(() => apply(value, parseJson(revision.content)) as JsonObject);
      }
      return { record, version: base.version, value, deltasSinceBase: tail.length };
    });
  }

  #candidateNextId(writes: readonly StorageWrite[]) {
    let nextId = this.#nextId;
    for (const write of writes) {
      const written = writeId(write);
      if (written !== undefined) nextId = Math.max(nextId, written + 1);
    }
    return nextId;
  }

  #checkGlobalIds(writes: readonly StorageWrite[]) {
    return Effect.gen({ self: this }, function* () {
      const claimed = new Map<number, string>();
      for (const write of writes) {
        if (write.type === "document.change" || write.type === "document.retire") continue;
        const document = write.type === "document.create" || write.type === "document.copy";
        const table = document ? "document" : write.type;
        const written = document ? write.record.id : write.value.id;
        const existing = (yield* this.#one<{ record_type: string }>(
          `SELECT record_type FROM ${this.#t.recordIds} WHERE object = $1 AND id = ?`,
          written,
        ))?.record_type;
        const earlier = claimed.get(written);
        if (table === "conversation" || table === "entry" || table === "document") {
          if (existing !== undefined) {
            return yield* refuse(new Error(`ID ${written} already belongs to ${existing}`));
          }
          if (earlier !== undefined) {
            return yield* refuse(new Error(`ID ${written} is written more than once`));
          }
        } else {
          if (existing !== undefined && existing !== table) {
            return yield* refuse(new Error(`ID ${written} already belongs to ${existing}`));
          }
          if (earlier !== undefined && earlier !== table) {
            return yield* refuse(new Error(`ID ${written} is written as two record types`));
          }
        }
        claimed.set(written, table);
      }
    });
  }

  #prepareDocumentActions(writes: readonly StorageWrite[]) {
    const actions = new Map<number, DocumentAction>();
    for (const write of writes) {
      if (
        write.type !== "document.create" &&
        write.type !== "document.copy" &&
        write.type !== "document.change" &&
        write.type !== "document.retire"
      ) {
        continue;
      }
      const documentId =
        write.type === "document.create" || write.type === "document.copy"
          ? write.record.id
          : write.id;
      let action = actions.get(documentId);
      if (action === undefined) {
        action = { retire: false };
        actions.set(documentId, action);
      }
      switch (write.type) {
        case "document.create":
        case "document.copy":
          if (
            action.create !== undefined ||
            action.content !== undefined ||
            action.copy !== undefined
          ) {
            throw new Error(`Document ${documentId} has more than one content command`);
          }
          action.create = write.record;
          if (write.type === "document.create") action.content = write.content;
          else action.copy = write.source;
          break;
        case "document.change":
          if (action.content !== undefined || action.copy !== undefined) {
            throw new Error(`Document ${documentId} has more than one content command`);
          }
          action.content = write.content;
          break;
        case "document.retire":
          if (action.retire) throw new Error(`Document ${documentId} is retired more than once`);
          action.retire = true;
          break;
      }
    }
    return actions;
  }

  #checkDocumentActions(actions: Map<number, DocumentAction>) {
    return Effect.gen({ self: this }, function* () {
      const liveCounts = new Map<string, number>();
      for (const [documentId, action] of actions) {
        if (action.copy !== undefined && actions.has(action.copy.id)) {
          return yield* refuse(
            new Error(`Document copy ${documentId} source is changed in the copy batch`),
          );
        }
        const row = yield* this.#one<{ record: string }>(
          `SELECT record FROM ${this.#t.documents} WHERE object = $1 AND id = ?`,
          documentId,
        );
        const existing = row === undefined ? undefined : parseJson<DocumentRecord>(row.record);
        if (action.create === undefined && existing === undefined) {
          return yield* refuse(new Error(`Unknown document: ${documentId}`));
        }
        if (action.create !== undefined && existing !== undefined) {
          return yield* refuse(new Error(`Document ${documentId} already exists`));
        }
        if (existing?.retiredAt !== undefined) {
          return yield* refuse(new Error(`Document ${documentId} is retired`));
        }
        if (action.content?.kind === "delta") {
          const previous = yield* this.#one<{ version: number }>(
            `SELECT version FROM ${this.#t.documentRevisions} WHERE object = $1 AND document_id = ? ORDER BY seq DESC LIMIT 1`,
            documentId,
          );
          if (previous === undefined) {
            return yield* refuse(new Error(`Document ${documentId} delta has no base`));
          }
          if (previous.version !== action.content.version) {
            return yield* refuse(
              new Error(`Document ${documentId} version transition requires a base`),
            );
          }
        }
        const record = (action.create ?? existing)!;
        const key = addressKey(record);
        let live = liveCounts.get(key);
        if (live === undefined) live = (yield* this.#hasCurrentDocument(record)) ? 1 : 0;
        if (action.retire && existing !== undefined) live--;
        if (action.create !== undefined && !action.retire) live++;
        liveCounts.set(key, live);
      }
      for (const live of liveCounts.values()) {
        if (live > 1) {
          return yield* refuse(new Error("Document address already has a current incarnation"));
        }
      }
    });
  }

  #hasCurrentDocument(address: DocumentAddress) {
    const parts = addressParts(address);
    return Effect.map(
      this.#one<{ id: string }>(
        `SELECT id FROM ${this.#t.documents}
          WHERE object = $1 AND kind = ? AND scope_kind = ? AND owner_id = ? AND family = ? AND key_value = ? AND retired_at IS NULL
          LIMIT 1`,
        parts.kind,
        parts.scopeKind,
        parts.ownerId,
        parts.family,
        parts.keyValue,
      ),
      (row) => row !== undefined,
    );
  }

  /** Resolve each copy to a base of its source's state before this batch, which may not change the source. */
  #resolveCopies(actions: Map<number, DocumentAction>) {
    return Effect.gen({ self: this }, function* () {
      for (const [documentId, action] of actions) {
        if (action.copy === undefined) continue;
        const copy = action.copy;
        const rejected = (cause: unknown) =>
          new Refused({
            error: new Error(`Document copy ${documentId} was rejected`, { cause }),
          });
        const stored = yield* this.#materializeDocument(copy.id, copy.at).pipe(
          Effect.catchTag("Refused", (refusal) => Effect.fail(rejected(refusal.error))),
        );
        if (stored === undefined) {
          return yield* rejected(new Error(`Fork source document ${copy.id} cannot be read`));
        }
        const create = action.create!;
        if (
          stored.record.scope.kind !== "conversation" ||
          create.scope.kind !== "conversation" ||
          stored.record.kind !== create.kind ||
          stored.record.key !== create.key ||
          stored.record.history !== create.history ||
          stored.record.fork !== create.fork
        ) {
          return yield* rejected(
            new Error(`Fork source document ${copy.id} does not match the copied record`),
          );
        }
        action.content = { kind: "base", version: stored.version, value: stored.value };
      }
    });
  }

  #claimId(written: number, table: string) {
    return this.#query(
      `INSERT INTO ${this.#t.recordIds} (object, id, record_type) VALUES ($1, ?, ?) ON CONFLICT (object, id) DO NOTHING`,
      written,
      table,
    );
  }

  #applyTableWrite(write: StorageWrite, seq: Seq) {
    const t = this.#t;
    return Effect.gen({ self: this }, function* () {
      switch (write.type) {
        case "conversation":
          yield* this.#claimId(write.value.id, "conversation");
          yield* this.#query(
            `INSERT INTO ${t.conversations} (object, id, owner_conversation_id, owner_task_id, record) VALUES ($1, ?, ?, ?, ?)`,
            write.value.id,
            write.value.owner?.conversationId ?? null,
            write.value.owner?.taskId ?? null,
            encodeJson(write.value),
          );
          break;
        case "entry":
          yield* this.#claimId(write.value.id, "entry");
          yield* this.#query(
            `INSERT INTO ${t.entries} (object, id, conversation_id, head, commit_seq, record) VALUES ($1, ?, ?, ?, ?, ?)`,
            write.value.id,
            write.value.conversationId,
            write.value.head ?? null,
            seq,
            encodeJson(write.value),
          );
          break;
        case "task":
          yield* this.#claimId(write.value.id, "task");
          yield* this.#query(
            `INSERT INTO ${t.tasks} (object, id, conversation_id, kind, status, abort_requested, background, record)
              VALUES ($1, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (object, id) DO UPDATE SET conversation_id = excluded.conversation_id, kind = excluded.kind,
              status = excluded.status, abort_requested = excluded.abort_requested,
              background = excluded.background, record = excluded.record`,
            write.value.id,
            write.value.conversationId,
            encodeIndexed(write.value.kind),
            write.value.state.status,
            write.value.abortRequested ? 1 : 0,
            write.value.background ? 1 : 0,
            encodeJson(write.value),
          );
          break;
        case "submission":
          yield* this.#claimId(write.value.id, "submission");
          yield* this.#query(
            `INSERT INTO ${t.submissions} (object, id, conversation_id, request_id, status, record) VALUES ($1, ?, ?, ?, ?, ?)
              ON CONFLICT (object, id) DO UPDATE SET conversation_id = excluded.conversation_id,
              request_id = excluded.request_id, status = excluded.status, record = excluded.record`,
            write.value.id,
            write.value.conversationId,
            write.value.requestId === undefined ? null : encodeIndexed(write.value.requestId),
            write.value.status,
            encodeJson(write.value),
          );
          break;
        default:
          break;
      }
    });
  }

  #applyDocumentActions(actions: Map<number, DocumentAction>, seq: Seq) {
    const t = this.#t;
    return Effect.gen({ self: this }, function* () {
      for (const [documentId, action] of actions) {
        // Copies were resolved to their content by `#resolveCopies`.
        const content = action.content;
        let record: DocumentRecord;
        if (action.create !== undefined) {
          record = {
            ...action.create,
            createdAt: seq,
            ...(action.retire ? { retiredAt: seq } : {}),
          } as DocumentRecord;
          const parts = addressParts(record);
          yield* this.#claimId(documentId, "document");
          yield* this.#query(
            `INSERT INTO ${t.documents}
              (object, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
              VALUES ($1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            documentId,
            parts.kind,
            parts.family,
            parts.keyValue,
            parts.scopeKind,
            parts.ownerId,
            seq,
            action.retire ? seq : null,
            encodeJson(record),
          );
        } else {
          const row = yield* this.#one<{ record: string }>(
            `SELECT record FROM ${t.documents} WHERE object = $1 AND id = ?`,
            documentId,
          );
          record = parseJson<DocumentRecord>(row!.record);
        }
        if (content !== undefined) {
          // A document that keeps only its current content drops what came before a new base.
          if (content.kind === "base" && isCurrentOnly(record)) {
            yield* this.#query(
              `DELETE FROM ${t.documentRevisions} WHERE object = $1 AND document_id = ?`,
              documentId,
            );
          }
          yield* this.#query(
            `INSERT INTO ${t.documentRevisions} (object, document_id, seq, kind, version, content) VALUES ($1, ?, ?, ?, ?, ?)`,
            documentId,
            seq,
            content.kind,
            content.version,
            content.kind === "base" ? encodeJson(content.value) : encodeJson(content.ops),
          );
        }
        if (action.retire) {
          if (action.create === undefined) {
            record = { ...record, retiredAt: seq };
            yield* this.#query(
              `UPDATE ${t.documents} SET retired_at = ?, record = ? WHERE object = $1 AND id = ?`,
              seq,
              encodeJson(record),
              documentId,
            );
          }
          if (isCurrentOnly(record)) {
            yield* this.#query(
              `DELETE FROM ${t.documentRevisions} WHERE object = $1 AND document_id = ?`,
              documentId,
            );
          }
        }
      }
    });
  }
}
