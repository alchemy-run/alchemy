/**
 * A directory of a container kept in a Durable Object's SQLite storage: the
 * store, and how the copy reaches a Cloudflare Container. The copy itself is
 * `alchemy/SandboxWorkspace`, which every sandbox platform shares.
 *
 * @internal
 */
import type * as cf from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import {
  CHUNK_BYTES,
  concatBytes,
  type WorkspaceEntry,
  type WorkspaceStore,
  type WorkspaceTransport,
} from "alchemy/SandboxWorkspace";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ContainerError } from "./Container.ts";
import type { ContainerExecOptions, ContainerProcess } from "./ContainerClient.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

type Row = {
  path: string;
  kind: string;
  mode: number;
  size: number;
  ctime: number;
  target: string | null;
};

/**
 * A workspace store in a Durable Object's SQLite, in tables named after
 * `id`. Rows are capped at 2 MiB, so a file is kept in 1 MiB pieces. Every
 * call is synchronous SQLite.
 */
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
  const begin = (file: WorkspaceEntry, ctime: number, target?: string) => {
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
  const append = (path: string, index: number, data: Uint8Array) => {
    sql.exec(
      `INSERT OR REPLACE INTO ${chunks} (path, idx, data) VALUES (?, ?, ?)`,
      path,
      index,
      data,
    );
  };
  const readChunks = (path: string): Array<Uint8Array> =>
    sql
      .exec<{ data: ArrayBuffer }>(`SELECT data FROM ${chunks} WHERE path = ? ORDER BY idx`, path)
      .toArray()
      .map((row) => new Uint8Array(row.data));
  const one = (path: string) =>
    sql.exec<Row>(`SELECT * FROM ${files} WHERE path = ?`, path).toArray()[0];

  return {
    list: Effect.sync(() =>
      sql.exec<Row>(`SELECT * FROM ${files} ORDER BY path`).toArray().map(entry),
    ),
    stat: (path) =>
      Effect.sync(() => {
        const row = one(path);
        return row === undefined ? undefined : entry(row);
      }),
    read: (path) =>
      Effect.sync(() => (one(path) === undefined ? undefined : concatBytes(readChunks(path)))),
    write: (file, data, ctime, target) =>
      Effect.sync(() => {
        begin({ ...file, size: data.byteLength }, ctime, target);
        for (let offset = 0, index = 0; offset < data.byteLength; offset += CHUNK_BYTES, index++) {
          append(file.path, index, data.subarray(offset, offset + CHUNK_BYTES));
        }
      }),
    begin: (file, ctime, target) => Effect.sync(() => begin(file, ctime, target)),
    append: (path, index, data) => Effect.sync(() => append(path, index, data)),
    remove: (path, tombstone) =>
      Effect.sync(() => {
        sql.exec(`DELETE FROM ${chunks} WHERE path = ?`, path);
        sql.exec(`DELETE FROM ${files} WHERE path = ?`, path);
        if (tombstone) sql.exec(`INSERT OR REPLACE INTO ${gone} (path) VALUES (?)`, path);
      }),
    target: (path) => Effect.sync(() => one(path)?.target ?? undefined),
    // A file's pieces are read when the stream is, one file at a time.
    chunks: (path) => Stream.suspend(() => Stream.fromIterable(readChunks(path))),
    tombstones: Effect.sync(() =>
      sql
        .exec<{ path: string }>(`SELECT path FROM ${gone}`)
        .toArray()
        .map((row) => row.path),
    ),
    settled: (ctimes) =>
      Effect.sync(() => {
        sql.exec(`DELETE FROM ${gone}`);
        for (const [path, ctime] of ctimes) {
          sql.exec(`UPDATE ${files} SET ctime = ? WHERE path = ?`, ctime, path);
        }
      }),
    clear: Effect.sync(() => {
      sql.exec(`DELETE FROM ${chunks}`);
      sql.exec(`DELETE FROM ${files}`);
      sql.exec(`DELETE FROM ${gone}`);
    }),
  };
};

// ---------------------------------------------------------------------------
// The transport
// ---------------------------------------------------------------------------

/** Runs a command in the running container. */
export type WorkspaceExec = (
  cmd: string[],
  options?: ContainerExecOptions,
) => Effect.Effect<ContainerProcess, ContainerError, RuntimeContext | Scope.Scope>;

/** The copy over a container's `exec`: archives stream through the command's stdin and stdout. */
export const containerTransport = (
  exec: WorkspaceExec,
): WorkspaceTransport<ContainerError, RuntimeContext> => ({
  fail: (message) => new ContainerError({ message }),
  run: (cmd) =>
    Effect.gen(function* () {
      const process = yield* exec(cmd);
      const output = yield* process.output();
      return {
        exitCode: output.exitCode,
        stdout: decoder.decode(output.stdout),
        stderr: decoder.decode(output.stderr),
      };
    }).pipe(Effect.scoped),
  archive: (root, files, receive) =>
    Effect.gen(function* () {
      const names = encoder.encode(files.map((file) => file.path).join("\n") + "\n");
      const process = yield* exec(["tar", "-cf", "-", "-C", root, "-T", "-"], {
        stdin: "pipe",
        stderr: "pipe",
      });
      yield* Effect.all(
        [
          Stream.run(Stream.make(names), process.stdin!),
          Stream.runForEach(process.stdout!, receive),
        ],
        { concurrency: "unbounded", discard: true },
      );
      const exitCode = yield* process.exitCode;
      // tar exits 1 when a file changed or vanished while it was read: the next pull has it.
      if (exitCode > 1) {
        return yield* new ContainerError({ message: `Workspace copy out exited ${exitCode}` });
      }
    }).pipe(Effect.scoped),
  extract: (root, tar) =>
    Effect.gen(function* () {
      const process = yield* exec(["sh", "-c", 'mkdir -p "$0" && tar -xf - -C "$0"', root], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
      });
      const [, output] = yield* Effect.all([Stream.run(tar, process.stdin!), process.output()], {
        concurrency: "unbounded",
      });
      if (output.exitCode !== 0) {
        return yield* new ContainerError({
          message: `Workspace copy in exited ${output.exitCode}: ${decoder
            .decode(output.stderr)
            .trim()
            .slice(0, 500)}`,
        });
      }
    }).pipe(Effect.scoped),
});
