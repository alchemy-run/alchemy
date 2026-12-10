/**
 * Rows stored without what their key or their object already says: a field
 * a row's base gives is left out when stored, and put back when read.
 *
 * @internal
 */
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";

/**
 * What a row's fields are when it is read, in the order the row has them: a
 * value fills the field in, `undefined` keeps the field the row stores, and
 * an object is the base of a field that is itself an object.
 */
export interface RowBase {
  readonly [field: string]: unknown;
}

/** Marks a row stored without its base: rows without it are read as they are. */
const PACKED = "~";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The fields of an object JSON writes: those whose value is neither undefined nor a function. */
const jsonKeys = (value: Record<string, unknown>) =>
  Object.keys(value).filter((key) => value[key] !== undefined && typeof value[key] !== "function");

/**
 * Whether two values are written as the same JSON, fields in the same order,
 * without writing either: `JSON.stringify(a) === JSON.stringify(b)`.
 */
export const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null ||
    "toJSON" in a ||
    "toJSON" in b
  ) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    // JSON writes an array's undefined and function items as null.
    const item = (value: unknown) =>
      value === undefined || typeof value === "function" ? null : value;
    for (let index = 0; index < a.length; index++) {
      if (!sameJson(item(a[index]), item(b[index]))) return false;
    }
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = jsonKeys(left);
  const others = jsonKeys(right);
  if (keys.length !== others.length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    if (key !== others[index] || !sameJson(left[key], right[key])) return false;
  }
  return true;
};

const leaveOut = (row: Record<string, unknown>, base: RowBase): Record<string, unknown> => {
  const kept: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) {
    const known = base[field];
    if (known === undefined) kept[field] = value;
    else if (isRecord(known) && isRecord(value)) {
      const inner = leaveOut(value, known);
      if (Object.keys(inner).length > 0) kept[field] = inner;
    } else if (!sameJson(known, value)) kept[field] = value;
  }
  return kept;
};

const putBack = (kept: Record<string, unknown>, base: RowBase): Record<string, unknown> => {
  const row: Record<string, unknown> = {};
  for (const [field, known] of Object.entries(base)) {
    const value = kept[field];
    if (known === undefined) {
      if (value !== undefined) row[field] = value;
    } else if (isRecord(known)) {
      row[field] = isRecord(value)
        ? putBack(value, known)
        : value === undefined
          ? putBack({}, known)
          : value;
    } else row[field] = value === undefined ? known : value;
  }
  for (const [field, value] of Object.entries(kept)) if (!(field in base)) row[field] = value;
  return row;
};

/**
 * A row as it is stored: without the fields `base` gives. A row that would
 * not read back exactly as it is (a field in another order, one `base`
 * would add) is stored whole.
 */
export const packRow = <A>(row: A, base: (row: Record<string, unknown>) => RowBase): unknown => {
  if (!isRecord(row)) return row;
  const packed = { [PACKED]: 1, ...leaveOut(row, base(row)) };
  return sameJson(unpackRow(packed, base), row) ? packed : row;
};

/** A stored row as it was written, whichever way it was stored. */
export const unpackRow = <A>(
  stored: unknown,
  base: (row: Record<string, unknown>) => RowBase,
): A => {
  if (!isRecord(stored) || stored[PACKED] !== 1) return stored as A;
  const { [PACKED]: _, ...kept } = stored;
  return putBack(kept, base(kept)) as A;
};

/** The id in a stream's name: `Conversation/c-1` names `c-1`. */
const idOf = (stream: unknown) =>
  typeof stream === "string" && stream.includes("/")
    ? stream.slice(stream.indexOf("/") + 1)
    : undefined;

const field = (row: unknown, name: string): unknown => (isRecord(row) ? row[name] : undefined);

/**
 * An event's envelope at `seq` in its stream: its id is in the stream's
 * name, its seq in the row's key, and its correlation id is its command id
 * unless it says otherwise.
 */
export const envelopeBase = (seq: number, envelope: unknown, correlated = true): RowBase => ({
  id: idOf(field(envelope, "stream")),
  stream: undefined,
  seq,
  at: undefined,
  commandId: undefined,
  correlationId: correlated ? field(envelope, "commandId") : undefined,
});

/** A stored event (`event:<seq>`) of an aggregate's log. */
export const eventBase =
  (seq: number) =>
  (row: Record<string, unknown>): RowBase => ({
    event: undefined,
    envelope: envelopeBase(seq, row.envelope),
  });

/**
 * A view's or stream's entry (`entry:<seq>`). A stream's entries carry no
 * correlation id of their own (`correlated: false`).
 */
export const entryBase =
  (seq: number, correlated = true) =>
  (row: Record<string, unknown>): RowBase => ({
    seq,
    event: undefined,
    envelope: envelopeBase(seq, row.envelope, correlated),
  });

/**
 * A view key's input (`in:<n>`): the delivery it applied, which names the
 * view and the key, and is mostly the first entry it emitted (`entryAt`):
 * the same event, at the same time, for the same command.
 */
export const viewInputBase =
  (view: string, key: string, entryAt: (seq: number) => unknown) =>
  (row: Record<string, unknown>): RowBase => {
    const delivery = row.delivery;
    const seqs = row.seqs;
    const first = Array.isArray(seqs) && typeof seqs[0] === "number" ? seqs[0] : undefined;
    const entry = first === undefined ? undefined : entryAt(first);
    const source = field(delivery, "source");
    const envelope = field(entry, "envelope");
    return {
      delivery: {
        source: undefined,
        seq: undefined,
        origin:
          typeof source === "string" && source.includes("/")
            ? source.slice(0, source.indexOf("/"))
            : undefined,
        tag: field(field(delivery, "event") ?? field(entry, "event"), "_tag"),
        event: field(entry, "event"),
        envelope:
          envelope === undefined
            ? undefined
            : {
                id: idOf(source),
                stream: source,
                seq: field(delivery, "seq"),
                at: field(envelope, "at"),
                commandId: field(envelope, "commandId"),
                correlationId: field(envelope, "correlationId"),
                trace: field(envelope, "trace"),
              },
        target: { kind: "view", name: view },
        key,
      },
      seqs: undefined,
    };
  };

/** The seq in a log row's key: `event:000000000012` is 12. */
export const seqOfKey = (key: string) => Number(key.slice(key.indexOf(":") + 1));

/** The base of the rows under one prefix, by each row's key. */
export type RowBases = ReadonlyArray<
  readonly [prefix: string, base: (key: string) => (row: Record<string, unknown>) => RowBase]
>;

/**
 * `storage` with the rows under each prefix of `bases` stored without their
 * base: everything that reads and writes through it sees whole rows.
 */
export const rowStorage = (storage: ObjectStorage, bases: RowBases): ObjectStorage => {
  const baseOf = (key: string) => {
    for (const [prefix, base] of bases) if (key.startsWith(prefix)) return base(key);
    return undefined;
  };
  const pack = (key: string, value: unknown) => {
    const base = baseOf(key);
    return base === undefined ? value : packRow(value, base);
  };
  const unpack = <T>(key: string, value: T | undefined): T | undefined => {
    const base = baseOf(key);
    return base === undefined || value === undefined ? value : unpackRow<T>(value, base);
  };
  return {
    get: <T>(key: string) => Effect.map(storage.get<T>(key), (value) => unpack(key, value)),
    put: (<T>(keyOrEntries: string | Record<string, T>, value?: T) => {
      if (typeof keyOrEntries === "string") {
        return storage.put(keyOrEntries, pack(keyOrEntries, value));
      }
      const entries: Record<string, unknown> = {};
      for (const [key, row] of Object.entries(keyOrEntries)) entries[key] = pack(key, row);
      return storage.put(entries);
    }) as ObjectStorage["put"],
    delete: storage.delete.bind(storage) as ObjectStorage["delete"],
    list: <T>(options?: ListOptions) =>
      Effect.map(storage.list<T>(options), (rows) => {
        const out = new Map<string, T>();
        for (const [key, row] of rows) out.set(key, unpack(key, row) as T);
        return out;
      }),
    transaction: (effect) => storage.transaction(effect),
  };
};
