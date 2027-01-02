/**
 * Rows stored without what their key or their object already says: a field
 * a row's base gives is left out when stored, and put back when read.
 *
 * @internal
 */
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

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
    else if (Predicate.isObject(known) && Predicate.isObject(value)) {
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
    } else if (Predicate.isObject(known)) {
      row[field] = Predicate.isObject(value)
        ? putBack(value, known)
        : value === undefined
          ? putBack({}, known)
          : value;
    } else row[field] = value === undefined ? known : value;
  }
  for (const [field, value] of Object.entries(kept)) if (!(field in base)) row[field] = value;
  return row;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRACE = /^[0-9a-f]{32}$/;
const SPAN = /^[0-9a-f]{16}$/;

const shortHex = (hex: string) => Base64Url.encode(Hex.decode(hex).pipe(Result.getOrThrow));
const longHex = (text: string) =>
  Hex.encode(Base64Url.decode(text).pipe(Result.getOrThrow)).toLowerCase();

/** A command's id: a UUID in 22 characters after a `~`, and any other as it is. */
const shortId = (id: string) => (UUID.test(id) ? `~${shortHex(id.replaceAll("-", ""))}` : id);
const longId = (id: string) => {
  if (!id.startsWith("~") || id.length !== 23) return id;
  const hex = longHex(id.slice(1));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** What is left of an envelope, in a list: its stream, when, for which command, and its trace's two ids. */
type ShortEnvelope = readonly [
  stream: unknown,
  at: unknown,
  commandId: string,
  trace?: string,
  sampled?: 0 | 1,
];

/** Where a row keeps its {@link ShortEnvelope}. */
const ENVELOPE = "v";

const shorten = (kept: Record<string, unknown>): Record<string, unknown> => {
  const { envelope, ...rest } = kept;
  if (!Predicate.isObject(envelope) || ENVELOPE in rest) return kept;
  const { stream, at, commandId, trace, ...others } = envelope as Record<string, unknown>;
  if (typeof commandId !== "string" || Object.keys(others).length > 0) return kept;
  if (trace === undefined) return { ...rest, [ENVELOPE]: [stream, at, shortId(commandId)] };
  const { traceId, spanId, sampled } = trace as Record<string, unknown>;
  if (typeof traceId !== "string" || typeof spanId !== "string") return kept;
  if (!TRACE.test(traceId) || !SPAN.test(spanId)) return kept;
  return {
    ...rest,
    [ENVELOPE]: [stream, at, shortId(commandId), shortHex(traceId + spanId), sampled ? 1 : 0],
  };
};

const lengthen = (kept: Record<string, unknown>): Record<string, unknown> => {
  const { [ENVELOPE]: short, ...rest } = kept;
  if (!Array.isArray(short)) return kept;
  const [stream, at, commandId, ids, sampled] = short as unknown as ShortEnvelope;
  const envelope = { stream, at, commandId: longId(commandId) };
  if (ids === undefined) return { ...rest, envelope };
  const hex = longHex(ids);
  const trace = { traceId: hex.slice(0, 32), spanId: hex.slice(32), sampled: sampled === 1 };
  return { ...rest, envelope: { ...envelope, trace } };
};

/**
 * A row as it is stored: without the fields `base` gives, and its envelope
 * in a short form. A row that would not read back exactly as it is (a field
 * in another order, one `base` would add) is stored whole.
 */
export const packRow = <A>(row: A, base: (row: Record<string, unknown>) => RowBase): unknown => {
  if (!Predicate.isObject(row)) return row;
  const packed = { [PACKED]: 2, ...shorten(leaveOut(row, base(row))) };
  return sameJson(unpackRow(packed, base), row) ? packed : row;
};

/** A stored row as it was written, whichever way it was stored. */
export const unpackRow = <A>(
  stored: unknown,
  base: (row: Record<string, unknown>) => RowBase,
): A => {
  if (!Predicate.isObject(stored)) return stored as A;
  const { [PACKED]: format, ...rest } = stored as Record<string, unknown>;
  // 1: from before envelopes were shortened.
  if (format !== 1 && format !== 2) return stored as A;
  const kept = format === 2 ? lengthen(rest) : rest;
  return putBack(kept, base(kept)) as A;
};

/** The id in a stream's name: `Conversation/c-1` names `c-1`. */
const idOf = (stream: unknown) =>
  typeof stream === "string" && stream.includes("/")
    ? stream.slice(stream.indexOf("/") + 1)
    : undefined;

const field = (row: unknown, name: string): unknown =>
  Predicate.isObject(row) ? row[name] : undefined;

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
