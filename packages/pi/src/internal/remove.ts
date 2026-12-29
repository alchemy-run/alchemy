/**
 * Removing a conversation from Pi Durable's storage. Pi's `Storage` only
 * appends, so each kind of storage removes the records itself, by the layout
 * Pi stores them in (Pi Durable 1.10: SQLite schema version 3).
 *
 * A conversation is removed with the conversations its tasks own (its
 * subagents). One that another conversation was forked from is refused: the
 * fork reads its entries.
 *
 * @module
 */
import type { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { messageOf } from "alchemy/Util/error";
import * as Effect from "effect/Effect";
import { PiError } from "../Errors.ts";

/** The SQL a removal runs, on a database or inside one of its transactions. */
export interface SqlExecutor {
  readonly run: (sql: string, ...params: Array<number>) => Promise<void>;
  readonly all: <T extends object>(sql: string, ...params: Array<number>) => Promise<Array<T>>;
}

/** A SQLite database that runs a removal as one transaction. */
export interface SqlDatabase {
  readonly transaction: <T>(run: (transaction: SqlExecutor) => Promise<T>) => Promise<T>;
}

const forked = (conversationId: number, fork: number) =>
  new PiError({
    message: `Conversation ${conversationId} cannot be removed: conversation ${fork} was forked from it and reads its entries.`,
  });

/** Run a removal, which answers with why it was refused, having removed nothing. */
const removing = (remove: () => Promise<PiError | undefined> | PiError | undefined) =>
  Effect.tryPromise({
    try: async () => remove(),
    catch: (cause) =>
      new PiError({ message: `Removing a conversation: ${messageOf(cause)}`, cause }),
  }).pipe(
    Effect.flatMap((refused) => (refused === undefined ? Effect.void : Effect.fail(refused))),
  );

/**
 * Remove a conversation's rows from Pi's SQLite tables, under the table
 * `prefix` its storage was opened with, in one transaction.
 */
export const removeFromSqlite = (
  database: SqlDatabase,
  prefix: string,
  conversationId: number,
): Effect.Effect<void, PiError> => {
  const table = (name: string) => `${prefix}${name}`;
  return removing(() =>
    database.transaction(async (sql) => {
      // The conversation, and every conversation a task of one of them owns.
      const doomed = (
        await sql.all<{ id: number }>(
          `WITH RECURSIVE doomed(id) AS (
            SELECT id FROM ${table("conversations")} WHERE id = ?
            UNION
            SELECT owned.id FROM ${table("conversations")} AS owned
              JOIN doomed ON owned.owner_conversation_id = doomed.id
          ) SELECT id FROM doomed`,
          conversationId,
        )
      ).map((row) => Number(row.id));
      const parents = await sql.all<{ id: number; parent: number | null }>(
        `SELECT id, json_extract(record, '$.parent.conversationId') AS parent
          FROM ${table("conversations")}
          WHERE json_extract(record, '$.parent.conversationId') IS NOT NULL`,
      );
      for (const { id, parent } of parents) {
        if (parent !== null && doomed.includes(Number(parent)) && !doomed.includes(Number(id))) {
          return forked(Number(parent), Number(id));
        }
      }
      for (const id of doomed) {
        // A document belongs to a conversation, or to one of its tasks.
        const documents = `SELECT id FROM ${table("documents")}
          WHERE (scope_kind = 'conversation' AND owner_id = ?1)
            OR (scope_kind = 'task' AND owner_id IN (
              SELECT id FROM ${table("tasks")} WHERE conversation_id = ?1))`;
        await sql.run(
          `DELETE FROM ${table("document_revisions")} WHERE document_id IN (${documents})`,
          id,
        );
        // Every record's id is also claimed in one table of its own.
        await sql.run(
          `DELETE FROM ${table("record_ids")} WHERE id = ?1
            OR id IN (${documents})
            OR id IN (SELECT id FROM ${table("entries")} WHERE conversation_id = ?1)
            OR id IN (SELECT id FROM ${table("tasks")} WHERE conversation_id = ?1)
            OR id IN (SELECT id FROM ${table("submissions")} WHERE conversation_id = ?1)`,
          id,
        );
        await sql.run(`DELETE FROM ${table("documents")} WHERE id IN (${documents})`, id);
        await sql.run(`DELETE FROM ${table("entries")} WHERE conversation_id = ?1`, id);
        await sql.run(`DELETE FROM ${table("submissions")} WHERE conversation_id = ?1`, id);
        await sql.run(`DELETE FROM ${table("tasks")} WHERE conversation_id = ?1`, id);
        await sql.run(`DELETE FROM ${table("conversations")} WHERE id = ?1`, id);
      }
      return undefined;
    }),
  );
};

/** The records Pi's memory storage holds, as far as a removal reads and edits them. */
interface MemoryState {
  readonly recordTypes: Map<number, string>;
  readonly conversations: Map<
    number,
    { readonly parent?: { readonly conversationId: number }; readonly owner?: { taskId: number } }
  >;
  readonly conversationIds: Array<number>;
  readonly conversationIdsByOwnerConversation: Map<number, Array<number>>;
  readonly conversationIdsByOwnerTask: Map<number, Array<number>>;
  readonly entries: Map<number, { readonly conversationId: number }>;
  readonly entryIds: Map<number, Array<number>>;
  readonly headEntryIds: Map<number, Array<number>>;
  readonly entryCommitSeqs: Map<number, number>;
  readonly tasks: Map<number, { readonly conversationId: number }>;
  readonly taskIds: Array<number>;
  readonly taskIdsByStatus: Record<string, Array<number>>;
  readonly submissions: Map<number, { readonly conversationId: number }>;
  readonly submissionIds: Array<number>;
  readonly submissionIdsByStatus: Record<string, Array<number>>;
  readonly submissionIdsByRequest: Map<number, unknown>;
  readonly documents: Map<
    number,
    {
      readonly record: {
        readonly scope:
          | { readonly kind: "session" }
          | { readonly kind: "conversation"; readonly conversationId: number }
          | { readonly kind: "task"; readonly taskId: number };
      };
    }
  >;
  readonly documentAddresses: Map<string, { readonly ids: Array<number> }>;
  readonly documentIdsByScope: Map<string, Array<number>>;
}

const without = (ids: Array<number>, gone: ReadonlySet<number>) => {
  for (let index = ids.length - 1; index >= 0; index--) {
    if (gone.has(ids[index]!)) ids.splice(index, 1);
  }
};

/** Remove a conversation's records from Pi's memory storage, and from each index over them. */
export const removeFromMemory = (
  storage: MemoryStorage,
  conversationId: number,
): Effect.Effect<void, PiError> =>
  removing(() => {
    const state = (storage as unknown as { readonly state: MemoryState }).state;
    const doomed = new Set<number>();
    const queue = state.conversations.has(conversationId) ? [conversationId] : [];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (doomed.has(id)) continue;
      doomed.add(id);
      queue.push(...(state.conversationIdsByOwnerConversation.get(id) ?? []));
    }
    for (const [id, conversation] of state.conversations) {
      const parent = conversation.parent?.conversationId;
      if (parent !== undefined && doomed.has(parent) && !doomed.has(id)) {
        return forked(parent, id);
      }
    }
    const gone = new Set<number>(doomed);
    const tasks = new Set<number>();
    for (const [id, task] of state.tasks) {
      if (doomed.has(task.conversationId)) tasks.add(id);
    }
    for (const [id, entry] of state.entries) {
      if (!doomed.has(entry.conversationId)) continue;
      state.entries.delete(id);
      state.entryCommitSeqs.delete(id);
      gone.add(id);
    }
    for (const [id, submission] of state.submissions) {
      if (!doomed.has(submission.conversationId)) continue;
      state.submissions.delete(id);
      gone.add(id);
    }
    for (const [id, { record }] of state.documents) {
      const owned =
        (record.scope.kind === "conversation" && doomed.has(record.scope.conversationId)) ||
        (record.scope.kind === "task" && tasks.has(record.scope.taskId));
      if (!owned) continue;
      state.documents.delete(id);
      gone.add(id);
    }
    for (const id of tasks) {
      state.tasks.delete(id);
      state.conversationIdsByOwnerTask.delete(id);
      gone.add(id);
    }
    for (const id of doomed) {
      state.conversations.delete(id);
      state.conversationIdsByOwnerConversation.delete(id);
      state.entryIds.delete(id);
      state.headEntryIds.delete(id);
      state.submissionIdsByRequest.delete(id);
    }
    for (const id of gone) state.recordTypes.delete(id);
    // What is left of each index: the ids of the records that stay.
    without(state.conversationIds, gone);
    without(state.taskIds, gone);
    without(state.submissionIds, gone);
    for (const ids of Object.values(state.taskIdsByStatus)) without(ids, gone);
    for (const ids of Object.values(state.submissionIdsByStatus)) without(ids, gone);
    for (const ids of state.conversationIdsByOwnerConversation.values()) without(ids, gone);
    for (const ids of state.conversationIdsByOwnerTask.values()) without(ids, gone);
    for (const [key, address] of state.documentAddresses) {
      without(address.ids, gone);
      if (address.ids.length === 0) state.documentAddresses.delete(key);
    }
    for (const [key, ids] of state.documentIdsByScope) {
      without(ids, gone);
      if (ids.length === 0) state.documentIdsByScope.delete(key);
    }
    return undefined;
  });
