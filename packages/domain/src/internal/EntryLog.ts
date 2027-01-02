/**
 * A view key's entries as they are stored. Each entry carries the key's whole
 * state after it, so a key whose state grows with its events would store it
 * over and over. An entry keeps what changed since the entry before instead,
 * and the whole state again once those changes add up to its size: the log
 * grows with what changes, and reading an entry reads back no more than about
 * one state.
 *
 * @internal
 */
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { Json, ViewEntry } from "../Platform.ts";
import { applyDelta, type Delta, deltaOf } from "./Delta.ts";
import { sameJson } from "./Rows.ts";

const PREFIX = "entry:";
const keyOf = (seq: number) => `${PREFIX}${seq.toString().padStart(12, "0")}`;

/** Written when the state moves with no entry for it: the last entry's is no longer the key's. */
const MOVED = "entry-moved";

/** The most rows one put takes. */
const ROWS = 128;

/** An entry that keeps what changed in place of the state. */
interface DeltaEntry extends Omit<ViewEntry, "state"> {
  readonly d: Delta;
  /** The entry before it that keeps the whole state. */
  readonly k: number;
  /** How long the changes since that entry are, this one's included. */
  readonly n: number;
}

type StoredEntry = ViewEntry | DeltaEntry;

/** Where the log's next entry goes on from: the last entry, with its state. */
interface Tail {
  readonly seq: number;
  readonly state: Json;
  readonly k: number;
  readonly n: number;
}

const encode = (tail: Tail | undefined, entry: ViewEntry): readonly [StoredEntry, Tail] => {
  const whole = { seq: entry.seq, state: entry.state, k: entry.seq, n: 0 };
  // Nothing to go on from: no state, the first entry, or one after a gap.
  if (entry.state === null || tail === undefined || tail.state === null)
    return [entry, whole] as const;
  const d = deltaOf(tail.state, entry.state, entry.event);
  if (d === undefined) return [entry, whole] as const;
  const n = tail.n + JSON.stringify(d).length;
  if (n >= JSON.stringify(entry.state).length) return [entry, whole] as const;
  const { state, ...kept } = entry;
  return [
    { ...kept, d, k: tail.k, n } satisfies DeltaEntry,
    { seq: entry.seq, state, k: tail.k, n },
  ] as const;
};

/** Stored entries, oldest first, from one that keeps its state: each as it was, and the log's tail. */
const decode = (rows: ReadonlyArray<StoredEntry>) => {
  let tail: Tail | undefined;
  const entries = rows.map((row): ViewEntry => {
    if (!("d" in row)) {
      tail = { seq: row.seq, state: row.state, k: row.seq, n: 0 };
      return row;
    }
    const { d, k, n, seq, event, envelope, ...rest } = row;
    const state = applyDelta(tail!.state, d, event);
    tail = { seq, state, k, n };
    return { seq, event, envelope, state, ...rest };
  });
  return { entries, tail };
};

/** A view key's entries in `storage`. Writes go in the transaction of the caller. */
export const entryLog = (storage: ObjectStorage) => {
  const read = Effect.fn(function* (options: Omit<ListOptions, "prefix">) {
    const found = [...(yield* storage.list<StoredEntry>({ prefix: PREFIX, ...options })).values()];
    const rows = options.reverse ? found.reverse() : found;
    const first = rows[0];
    // It goes on from entries before it: read them too, from the last whole state.
    const lead =
      first !== undefined && "d" in first
        ? [
            ...(yield* storage.list<StoredEntry>({
              prefix: PREFIX,
              start: keyOf(first.k),
              end: keyOf(first.seq),
            })).values(),
          ]
        : [];
    const { entries, tail } = decode([...lead, ...rows]);
    const asked = entries.slice(lead.length);
    return { entries: options.reverse ? asked.reverse() : asked, tail };
  });

  const put = (rows: ReadonlyArray<StoredEntry>) =>
    Effect.forEach(
      Arr.chunksOf(rows, ROWS),
      (batch) => storage.put(Object.fromEntries(batch.map((row) => [keyOf(row.seq), row]))),
      { discard: true },
    );

  return {
    /** The entries a list of the `entry:` rows would give, in its order. */
    list: (options: Omit<ListOptions, "prefix">): Effect.Effect<ReadonlyArray<ViewEntry>> =>
      Effect.map(read(options), ({ entries }) => entries),
    /** Every entry, oldest first. */
    all: Effect.map(read({}), ({ entries }) => entries),
    /**
     * Add the entries of one commit, which took the key's state from `before`
     * to `after`.
     */
    append: Effect.fn(function* (entries: ReadonlyArray<ViewEntry>, before: Json, after: Json) {
      const first = entries[0];
      if (first === undefined) {
        // Moved with nothing emitted: said once, until the next entry.
        if (!sameJson(before, after) && (yield* storage.get(MOVED)) === undefined)
          yield* storage.put(MOVED, true);
        return;
      }
      let tail: Tail | undefined;
      if (first.seq > 1 && first.state !== null) {
        const last = yield* storage.get<StoredEntry>(keyOf(first.seq - 1));
        const moved = yield* storage.get(MOVED);
        if (moved !== undefined) {
          tail = (yield* read({ end: keyOf(first.seq), reverse: true, limit: 1 })).tail;
          yield* storage.delete(MOVED);
        } else if (last !== undefined) {
          // The last entry's state is the key's: nothing to read back.
          tail =
            "d" in last
              ? { seq: last.seq, state: before, k: last.k, n: last.n }
              : { seq: last.seq, state: last.state, k: last.seq, n: 0 };
        }
      }
      const rows: Array<StoredEntry> = [];
      for (const entry of entries) {
        const [row, next] = encode(tail, entry);
        rows.push(row);
        tail = next;
      }
      yield* put(rows);
      if (!sameJson(entries[entries.length - 1]!.state, after)) yield* storage.put(MOVED, true);
    }),
    /** Replace the whole log, for a key whose state is now `state`. */
    replace: Effect.fn(function* (entries: ReadonlyArray<ViewEntry>, state: Json) {
      const stored = new Map(yield* storage.list<StoredEntry>({ prefix: PREFIX }));
      let tail: Tail | undefined;
      const changed: Array<StoredEntry> = [];
      for (const entry of entries) {
        const [row, next] = encode(tail, entry);
        const key = keyOf(entry.seq);
        if (!sameJson(stored.get(key), row)) changed.push(row);
        stored.delete(key);
        tail = next;
      }
      yield* Effect.forEach(
        Arr.chunksOf([...stored.keys()], ROWS),
        (batch) => storage.delete(batch),
        { discard: true },
      );
      yield* put(changed);
      if (tail !== undefined && !sameJson(tail.state, state)) yield* storage.put(MOVED, true);
      else yield* storage.delete(MOVED);
    }),
  };
};
