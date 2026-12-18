/**
 * A directory of a container kept in its Durable Object's SQLite storage.
 *
 * The files are copied out of the container as each command ends, and back in
 * when it starts, with the tools every image has (`find`, `stat`, `tar`), so
 * nothing is installed. While the container is stopped the Durable Object
 * reads and writes the stored copy.
 *
 * @internal
 */
import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ContainerError } from "./Container.ts";
import type { ContainerExecOptions, ContainerProcess } from "./ContainerClient.ts";

/** A stored file, relative to the workspace's directory. */
export interface WorkspaceEntry {
  readonly path: string;
  readonly kind: "file" | "symlink";
  readonly mode: number;
  readonly size: number;
}

/** Durable Object SQLite rows are capped at 2 MiB. */
const CHUNK_BYTES = 1024 * 1024;
/** A file larger than this stays in the container. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const BLOCK = 512;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The stored copy of one directory. Every call is synchronous SQLite. */
export interface WorkspaceStore {
  readonly list: () => ReadonlyArray<WorkspaceEntry & { readonly ctime: number }>;
  readonly stat: (path: string) => WorkspaceEntry | undefined;
  readonly read: (path: string) => Uint8Array | undefined;
  /** `ctime` is the file's change time in the container, or -1 when the container lacks it. */
  readonly write: (
    entry: Omit<WorkspaceEntry, "size">,
    data: Uint8Array,
    ctime: number,
    target?: string,
  ) => void;
  readonly begin: (entry: WorkspaceEntry, ctime: number, target?: string) => void;
  readonly append: (path: string, index: number, data: Uint8Array) => void;
  readonly remove: (path: string, tombstone: boolean) => void;
  readonly target: (path: string) => string | undefined;
  readonly chunks: (path: string) => Iterable<Uint8Array>;
  /** Paths removed here while the container was stopped. */
  readonly tombstones: () => ReadonlyArray<string>;
  /** The container now holds what is stored. */
  readonly settled: (ctimes: ReadonlyMap<string, number>) => void;
  readonly clear: () => void;
}

type Row = {
  path: string;
  kind: string;
  mode: number;
  size: number;
  ctime: number;
  target: string | null;
};

export const makeWorkspaceStore = (sql: cf.SqlStorage, id: string): WorkspaceStore => {
  const files = `alchemy_ws_${id.replaceAll(/[^A-Za-z0-9]/g, "_")}_files`;
  const chunks = `alchemy_ws_${id.replaceAll(/[^A-Za-z0-9]/g, "_")}_chunks`;
  const gone = `alchemy_ws_${id.replaceAll(/[^A-Za-z0-9]/g, "_")}_removed`;
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${files} (path TEXT PRIMARY KEY, kind TEXT NOT NULL, mode INTEGER NOT NULL, size INTEGER NOT NULL, ctime INTEGER NOT NULL, target TEXT)`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${chunks} (path TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (path, idx)) WITHOUT ROWID`,
  );
  sql.exec(`CREATE TABLE IF NOT EXISTS ${gone} (path TEXT PRIMARY KEY)`);

  const entry = (row: Row): WorkspaceEntry & { ctime: number } => ({
    path: row.path,
    kind: row.kind === "symlink" ? "symlink" : "file",
    mode: row.mode,
    size: row.size,
    ctime: row.ctime,
  });
  const begin: WorkspaceStore["begin"] = (file, ctime, target) => {
    sql.exec(`DELETE FROM ${chunks} WHERE path = ?`, file.path);
    sql.exec(`DELETE FROM ${gone} WHERE path = ?`, file.path);
    sql.exec(
      `INSERT OR REPLACE INTO ${files} (path, kind, mode, size, ctime, target) VALUES (?, ?, ?, ?, ?, ?)`,
      file.path,
      file.kind,
      file.mode,
      file.size,
      ctime,
      target ?? null,
    );
  };
  const append: WorkspaceStore["append"] = (path, index, data) => {
    sql.exec(
      `INSERT OR REPLACE INTO ${chunks} (path, idx, data) VALUES (?, ?, ?)`,
      path,
      index,
      data,
    );
  };
  const readChunks = function* (path: string): Iterable<Uint8Array> {
    for (const row of sql.exec<{ data: ArrayBuffer }>(
      `SELECT data FROM ${chunks} WHERE path = ? ORDER BY idx`,
      path,
    )) {
      yield new Uint8Array(row.data);
    }
  };
  const one = (path: string) =>
    sql.exec<Row>(`SELECT * FROM ${files} WHERE path = ?`, path).toArray()[0];

  return {
    list: () => sql.exec<Row>(`SELECT * FROM ${files} ORDER BY path`).toArray().map(entry),
    stat: (path) => {
      const row = one(path);
      return row === undefined ? undefined : entry(row);
    },
    read: (path) => (one(path) === undefined ? undefined : concat([...readChunks(path)])),
    write: (file, data, ctime, target) => {
      begin({ ...file, size: data.byteLength }, ctime, target);
      for (let offset = 0, index = 0; offset < data.byteLength; offset += CHUNK_BYTES, index++) {
        append(file.path, index, data.subarray(offset, offset + CHUNK_BYTES));
      }
    },
    begin,
    append,
    remove: (path, tombstone) => {
      sql.exec(`DELETE FROM ${chunks} WHERE path = ?`, path);
      sql.exec(`DELETE FROM ${files} WHERE path = ?`, path);
      if (tombstone) sql.exec(`INSERT OR REPLACE INTO ${gone} (path) VALUES (?)`, path);
    },
    target: (path) => one(path)?.target ?? undefined,
    chunks: readChunks,
    tombstones: () =>
      sql
        .exec<{ path: string }>(`SELECT path FROM ${gone}`)
        .toArray()
        .map((row) => row.path),
    settled: (ctimes) => {
      sql.exec(`DELETE FROM ${gone}`);
      for (const [path, ctime] of ctimes) {
        sql.exec(`UPDATE ${files} SET ctime = ? WHERE path = ?`, ctime, path);
      }
    },
    clear: () => {
      sql.exec(`DELETE FROM ${chunks}`);
      sql.exec(`DELETE FROM ${files}`);
      sql.exec(`DELETE FROM ${gone}`);
    },
  };
};

// ---------------------------------------------------------------------------
// tar
// ---------------------------------------------------------------------------

const octal = (value: number, width: number) =>
  encoder.encode(value.toString(8).padStart(width - 1, "0") + "\0");

const header = (name: string, size: number, mode: number, type: string, link = ""): Uint8Array => {
  const block = new Uint8Array(BLOCK);
  block.set(encoder.encode(name).subarray(0, 100), 0);
  block.set(octal(mode & 0o7777, 8), 100);
  block.set(octal(0, 8), 108);
  block.set(octal(0, 8), 116);
  block.set(octal(size, 12), 124);
  block.set(octal(0, 12), 136);
  block.fill(0x20, 148, 156);
  block.set(encoder.encode(type), 156);
  block.set(encoder.encode(link).subarray(0, 100), 157);
  block.set(encoder.encode("ustar\0" + "00"), 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.set(encoder.encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);
  return block;
};

const padding = (size: number) => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK);

/** A name too long for the header goes in a GNU long-name entry before it. */
const named = function* (name: string, type: "L" | "K"): Iterable<Uint8Array> {
  const bytes = encoder.encode(name + "\0");
  yield header("././@LongLink", bytes.byteLength, 0o644, type);
  yield bytes;
  yield padding(bytes.byteLength);
};

/** The store's files as a tar archive, read from SQLite as it is consumed. */
export const tarOf = function* (store: WorkspaceStore): Iterable<Uint8Array> {
  for (const file of store.list()) {
    const target = file.kind === "symlink" ? (store.target(file.path) ?? "") : "";
    if (encoder.encode(file.path).byteLength > 100) yield* named(file.path, "L");
    if (encoder.encode(target).byteLength > 100) yield* named(target, "K");
    if (file.kind === "symlink") {
      yield header(file.path, 0, 0o777, "2", target);
      continue;
    }
    yield header(file.path, file.size, file.mode, "0");
    yield* store.chunks(file.path);
    yield padding(file.size);
  }
  yield new Uint8Array(BLOCK * 2);
};

const text = (block: Uint8Array, start: number, length: number) => {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
};

/** A tar archive read as it arrives: each file is written to the store in chunks. */
export const makeTarReader = (
  store: WorkspaceStore,
  ctimes: ReadonlyMap<string, number>,
): { readonly push: (bytes: Uint8Array) => void } => {
  let pending: Uint8Array = new Uint8Array(0);
  /** What the data being read is: a file's, a long name's, or skipped. */
  let current:
    | {
        kind: "file";
        path: string;
        remaining: number;
        pad: number;
        index: number;
        held: Uint8Array[];
        heldBytes: number;
      }
    | { kind: "name"; field: "path" | "link"; remaining: number; pad: number; held: Uint8Array[] }
    | { kind: "skip"; remaining: number; pad: number }
    | undefined;
  let longPath: string | undefined;
  let longLink: string | undefined;

  const flush = (file: Extract<typeof current, { kind: "file" }>) => {
    if (file.heldBytes === 0) return;
    store.append(file.path, file.index++, concat(file.held));
    file.held = [];
    file.heldBytes = 0;
  };

  const readHeader = (block: Uint8Array) => {
    if (block.every((byte) => byte === 0)) return;
    const size = parseInt(text(block, 124, 12).trim() || "0", 8);
    const type = text(block, 156, 1) || "0";
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;
    if (type === "L" || type === "K") {
      current = {
        kind: "name",
        field: type === "L" ? "path" : "link",
        remaining: size,
        pad,
        held: [],
      };
      return;
    }
    const prefix = text(block, 345, 155);
    const name = (longPath ?? (prefix ? `${prefix}/` : "") + text(block, 0, 100)).replace(
      /^\.\//,
      "",
    );
    const link = longLink ?? text(block, 157, 100);
    longPath = undefined;
    longLink = undefined;
    const mode = parseInt(text(block, 100, 8).trim() || "644", 8);
    const ctime = ctimes.get(name) ?? -1;
    if (type === "2") {
      store.begin({ path: name, kind: "symlink", mode, size: 0 }, ctime, link);
      return;
    }
    if (type !== "0" && type !== "7") {
      current = size > 0 ? { kind: "skip", remaining: size, pad } : undefined;
      return;
    }
    store.begin({ path: name, kind: "file", mode, size }, ctime);
    current =
      size > 0
        ? { kind: "file", path: name, remaining: size, pad, index: 0, held: [], heldBytes: 0 }
        : undefined;
  };

  return {
    push: (bytes) => {
      pending = pending.byteLength === 0 ? bytes : concat([pending, bytes]);
      for (;;) {
        if (current === undefined) {
          if (pending.byteLength < BLOCK) return;
          readHeader(pending.subarray(0, BLOCK));
          pending = pending.subarray(BLOCK);
          continue;
        }
        if (current.remaining > 0) {
          if (pending.byteLength === 0) return;
          const taken = pending.subarray(0, Math.min(pending.byteLength, current.remaining));
          pending = pending.subarray(taken.byteLength);
          current.remaining -= taken.byteLength;
          if (current.kind === "file") {
            current.held.push(taken);
            current.heldBytes += taken.byteLength;
            if (current.heldBytes >= CHUNK_BYTES) flush(current);
          } else if (current.kind === "name") {
            current.held.push(taken);
          }
          continue;
        }
        if (pending.byteLength < current.pad) return;
        pending = pending.subarray(current.pad);
        if (current.kind === "file") flush(current);
        if (current.kind === "name") {
          const value = decoder.decode(concat(current.held)).replace(/\0+$/, "");
          if (current.field === "path") longPath = value;
          else longLink = value;
        }
        current = undefined;
      }
    },
  };
};

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/** Runs a command in the running container. */
export type WorkspaceExec = (
  cmd: string[],
  options?: ContainerExecOptions,
) => Effect.Effect<ContainerProcess, ContainerError, RuntimeContext | Scope.Scope>;

const failed = (what: string, exitCode: number, stderr: ArrayBuffer) =>
  new ContainerError({
    message: `Workspace ${what} exited ${exitCode}: ${decoder.decode(stderr).trim().slice(0, 500)}`,
  });

type Listed = { ctime: number; size: number; path: string };

/** What the container holds under `root`, apart from the excluded directories. */
const manifest = (exec: WorkspaceExec, root: string, exclude: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const prune = exclude.flatMap((name, index) => [...(index === 0 ? [] : ["-o"]), "-name", name]);
    const process = yield* exec([
      "sh",
      "-c",
      'mkdir -p "$0" && cd "$0" && date +%s && find . "$@"',
      root,
      ...(prune.length === 0 ? [] : ["(", ...prune, ")", "-prune", "-o"]),
      "(",
      "-type",
      "f",
      "-o",
      "-type",
      "l",
      ")",
      "-exec",
      "stat",
      "-c",
      "%Z|%s|%n",
      "{}",
      "+",
    ]);
    const output = yield* process.output();
    if (output.exitCode !== 0) return yield* failed("listing", output.exitCode, output.stderr);
    const listed: Array<Listed> = [];
    const [clock, ...lines] = decoder.decode(output.stdout).split("\n");
    // A change time has whole seconds, so a file changed in the second it was
    // listed in could change again unseen. It is recorded as unknown, and the
    // next listing copies it again.
    const now = Number(clock);
    for (const line of lines) {
      const [ctime, size, ...name] = line.split("|");
      if (ctime === undefined || size === undefined || name.length === 0) continue;
      listed.push({
        ctime: Number(ctime) >= now ? -1 : Number(ctime),
        size: Number(size),
        path: name.join("|").replace(/^\.\//, ""),
      });
    }
    return listed;
  }).pipe(Effect.scoped);

/** Copy what changed in the container into the store. */
export const pullWorkspace = (
  exec: WorkspaceExec,
  store: WorkspaceStore,
  root: string,
  exclude: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const listed = yield* manifest(exec, root, exclude);
    const stored = new Map(store.list().map((file) => [file.path, file]));
    const present = new Set<string>();
    const changed: Array<Listed> = [];
    for (const file of listed) {
      present.add(file.path);
      const known = stored.get(file.path);
      if (
        file.ctime !== -1 &&
        known?.ctime === file.ctime &&
        (known.kind === "symlink" || known.size === file.size)
      ) {
        continue;
      }
      if (file.size <= MAX_FILE_BYTES) changed.push(file);
    }
    for (const path of stored.keys()) {
      if (!present.has(path)) store.remove(path, false);
    }
    if (changed.length === 0) return;
    const names = encoder.encode(changed.map((file) => file.path).join("\n") + "\n");
    const process = yield* exec(["tar", "-cf", "-", "-C", root, "-T", "-"], {
      stdin: "pipe",
      stderr: "pipe",
    });
    const reader = makeTarReader(store, new Map(changed.map((file) => [file.path, file.ctime])));
    yield* Effect.all(
      [
        Stream.run(Stream.make(names), process.stdin!),
        Stream.runForEach(process.stdout!, (bytes) => Effect.sync(() => reader.push(bytes))),
      ],
      { concurrency: "unbounded", discard: true },
    );
    const exitCode = yield* process.exitCode;
    // tar exits 1 when a file changed or vanished while it was read: the next pull has it.
    if (exitCode > 1) return yield* failed("copy out", exitCode, new ArrayBuffer(0));
  }).pipe(Effect.scoped);

/** Make the container's directory what the store holds. */
export const pushWorkspace = (
  exec: WorkspaceExec,
  store: WorkspaceStore,
  root: string,
  exclude: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const removed = store.tombstones();
    // In batches: one command's arguments are limited.
    for (let offset = 0; offset < removed.length; offset += 500) {
      const process = yield* exec([
        "sh",
        "-c",
        'cd "$0" 2>/dev/null && rm -f -- "$@"; true',
        root,
        ...removed.slice(offset, offset + 500),
      ]);
      yield* process.exitCode;
    }
    if (store.list().length > 0) {
      const process = yield* exec(["sh", "-c", 'mkdir -p "$0" && tar -xf - -C "$0"', root], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
      });
      const [, output] = yield* Effect.all(
        [Stream.run(Stream.fromIterable(tarOf(store)), process.stdin!), process.output()],
        { concurrency: "unbounded" },
      );
      if (output.exitCode !== 0) return yield* failed("copy in", output.exitCode, output.stderr);
    }
    // Record what the container now has, so the next pull copies only what changes after.
    const listed = yield* manifest(exec, root, exclude);
    store.settled(new Map(listed.map((file) => [file.path, file.ctime])));
  }).pipe(Effect.scoped);
