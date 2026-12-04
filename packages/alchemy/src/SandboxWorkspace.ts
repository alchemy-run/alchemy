/**
 * A directory of a sandbox kept in a store outside it, so its files outlive
 * the sandbox.
 *
 * The files are copied out of the sandbox as commands end, and back in when
 * a sandbox starts without them, with the tools every image has (`find`,
 * `stat`, `tar`), so nothing is installed. This module is the part every
 * platform shares: a platform supplies a {@link WorkspaceTransport} (how a
 * command runs and how bytes cross) and a {@link WorkspaceStore} (where the
 * files are kept).
 *
 * @module
 */
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** A stored file, relative to the workspace's directory. */
export interface WorkspaceEntry {
  readonly path: string;
  readonly kind: "file" | "symlink";
  readonly mode: number;
  readonly size: number;
}

/** Stores keep a file in pieces of at most this size. */
export const CHUNK_BYTES = 1024 * 1024;
/** A file larger than this stays in the sandbox. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const BLOCK = 512;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Join byte arrays into one. */
export const concatBytes = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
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

/** The stored copy of one directory. */
export interface WorkspaceStore {
  readonly list: Effect.Effect<ReadonlyArray<WorkspaceEntry & { readonly ctime: number }>>;
  readonly stat: (path: string) => Effect.Effect<WorkspaceEntry | undefined>;
  readonly read: (path: string) => Effect.Effect<Uint8Array | undefined>;
  /** `ctime` is the file's change time in the sandbox, or -1 when the sandbox lacks it. */
  readonly write: (
    entry: Omit<WorkspaceEntry, "size">,
    data: Uint8Array,
    ctime: number,
    target?: string,
  ) => Effect.Effect<void>;
  /** Start a file over: its pieces follow through `append`, in order. */
  readonly begin: (entry: WorkspaceEntry, ctime: number, target?: string) => Effect.Effect<void>;
  readonly append: (path: string, index: number, data: Uint8Array) => Effect.Effect<void>;
  /** With `tombstone`, the next copy into a sandbox removes the file there too. */
  readonly remove: (path: string, tombstone: boolean) => Effect.Effect<void>;
  /** What a symlink points at. */
  readonly target: (path: string) => Effect.Effect<string | undefined>;
  /** A file's pieces, in order. */
  readonly chunks: (path: string) => Stream.Stream<Uint8Array>;
  /** Paths removed here while the sandbox was stopped. */
  readonly tombstones: Effect.Effect<ReadonlyArray<string>>;
  /** The sandbox now holds what is stored. */
  readonly settled: (ctimes: ReadonlyMap<string, number>) => Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
}

// ---------------------------------------------------------------------------
// The transport
// ---------------------------------------------------------------------------

/** How the copy reaches a running sandbox. */
export interface WorkspaceTransport<E, R> {
  /** Run a command to completion, as a user who can read the whole directory. */
  readonly run: (
    cmd: [string, ...string[]],
  ) => Effect.Effect<
    { readonly exitCode: number; readonly stdout: string; readonly stderr: string },
    E,
    R
  >;
  /**
   * Archive `files` (paths relative to `root`) with `tar`, and hand over the
   * archive's bytes in order as `receive` asks for them. More than one
   * archive may follow another.
   */
  readonly archive: (
    root: string,
    files: ReadonlyArray<{ readonly path: string; readonly size: number }>,
    receive: (bytes: Uint8Array) => Effect.Effect<void>,
  ) => Effect.Effect<void, E, R>;
  /** Unpack one `tar` archive into `root`. */
  readonly extract: (root: string, tar: Stream.Stream<Uint8Array>) => Effect.Effect<void, E, R>;
  /** The platform's error for a copy that failed. */
  readonly fail: (message: string) => E;
}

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
const named = (name: string, type: "L" | "K"): ReadonlyArray<Uint8Array> => {
  const bytes = encoder.encode(name + "\0");
  return [header("././@LongLink", bytes.byteLength, 0o644, type), bytes, padding(bytes.byteLength)];
};

/** The store's files as a tar archive, read from the store as it is consumed. */
export const tarOf = (store: WorkspaceStore): Stream.Stream<Uint8Array> =>
  Stream.unwrap(
    Effect.map(store.list, (files) =>
      Stream.concat(
        Stream.flatMap(Stream.fromIterable(files), (file) =>
          Stream.unwrap(
            Effect.map(
              file.kind === "symlink"
                ? Effect.map(store.target(file.path), (target) => target ?? "")
                : Effect.succeed(""),
              (target) => {
                const names = [
                  ...(encoder.encode(file.path).byteLength > 100 ? named(file.path, "L") : []),
                  ...(encoder.encode(target).byteLength > 100 ? named(target, "K") : []),
                ];
                if (file.kind === "symlink") {
                  return Stream.fromIterable([...names, header(file.path, 0, 0o777, "2", target)]);
                }
                return Stream.concat(
                  Stream.fromIterable([...names, header(file.path, file.size, file.mode, "0")]),
                  Stream.concat(store.chunks(file.path), Stream.make(padding(file.size))),
                );
              },
            ),
          ),
        ),
        Stream.make(new Uint8Array(BLOCK * 2)),
      ),
    ),
  );

const text = (block: Uint8Array, start: number, length: number) => {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
};

/** A tar archive read as it arrives: each file is written to the store in pieces. */
export const makeTarReader = (
  store: WorkspaceStore,
  ctimes: ReadonlyMap<string, number>,
): { readonly push: (bytes: Uint8Array) => Effect.Effect<void> } => {
  let pending: Uint8Array = new Uint8Array(0);
  type File = {
    kind: "file";
    path: string;
    remaining: number;
    pad: number;
    index: number;
    held: Uint8Array[];
    heldBytes: number;
  };
  /** What the data being read is: a file's, a long name's, or skipped. */
  let current:
    | File
    | { kind: "name"; field: "path" | "link"; remaining: number; pad: number; held: Uint8Array[] }
    | { kind: "skip"; remaining: number; pad: number }
    | undefined;
  let longPath: string | undefined;
  let longLink: string | undefined;

  const flush = (file: File) =>
    Effect.suspend(() => {
      if (file.heldBytes === 0) return Effect.void;
      const data = concatBytes(file.held);
      file.held = [];
      file.heldBytes = 0;
      return store.append(file.path, file.index++, data);
    });

  const readHeader = (block: Uint8Array): Effect.Effect<void> => {
    if (block.every((byte) => byte === 0)) return Effect.void;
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
      return Effect.void;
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
      return store.begin({ path: name, kind: "symlink", mode, size: 0 }, ctime, link);
    }
    if (type !== "0" && type !== "7") {
      current = size > 0 ? { kind: "skip", remaining: size, pad } : undefined;
      return Effect.void;
    }
    current =
      size > 0
        ? { kind: "file", path: name, remaining: size, pad, index: 0, held: [], heldBytes: 0 }
        : undefined;
    return store.begin({ path: name, kind: "file", mode, size }, ctime);
  };

  return {
    push: Effect.fnUntraced(function* (bytes: Uint8Array) {
      pending = pending.byteLength === 0 ? bytes : concatBytes([pending, bytes]);
      for (;;) {
        if (current === undefined) {
          if (pending.byteLength < BLOCK) return;
          const block = pending.subarray(0, BLOCK);
          pending = pending.subarray(BLOCK);
          yield* readHeader(block);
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
            if (current.heldBytes >= CHUNK_BYTES) yield* flush(current);
          } else if (current.kind === "name") {
            current.held.push(taken);
          }
          continue;
        }
        if (pending.byteLength < current.pad) return;
        pending = pending.subarray(current.pad);
        if (current.kind === "file") yield* flush(current);
        if (current.kind === "name") {
          const value = decoder.decode(concatBytes(current.held)).replace(/\0+$/, "");
          if (current.field === "path") longPath = value;
          else longLink = value;
        }
        current = undefined;
      }
    }),
  };
};

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

type Listed = { ctime: number; size: number; path: string };

/** What a copy takes from the sandbox's directory. */
export interface WorkspaceSelection {
  /** Directory names left out, wherever they are under the directory. */
  readonly exclude: ReadonlyArray<string>;
  /**
   * Leave out what git ignores, in every repository under the directory.
   * Needs `git` in the image; without it every file is taken.
   */
  readonly gitignore: boolean;
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The command that lists the directory: the sandbox's clock, then a line of
 * `type|change time|size|path` for each file and link.
 *
 * With `gitignore`, files outside any repository are listed by `find`, which
 * stops at each repository. A repository's files are the ones git tracks or
 * would add, and everything under its `.git`. A repository git cannot read
 * is listed whole, so nothing in it is ever taken for removed.
 */
const listing = (root: string, { exclude, gitignore }: WorkspaceSelection) => {
  const prune =
    exclude.length === 0
      ? ""
      : `\\( ${exclude.map((name) => `-name ${quote(name)}`).join(" -o ")} \\) -prune -o`;
  const files = `\\( -type f -o -type l \\) -exec stat -c "$F" {} +`;
  const all = `find . ${prune} ${files}`;
  return [
    `mkdir -p ${quote(root)} && cd ${quote(root)} && date +%s || exit 1`,
    `F='%F|%Z|%s|%n'`,
    ...(gitignore
      ? [
          `if command -v git >/dev/null 2>&1; then`,
          `  find . ${prune} -type d -exec test -e '{}/.git' ';' -prune -o ${files}`,
          `  find . ${prune} -name .git -print -prune | while IFS= read -r g; do`,
          `    d=\${g%/.git}`,
          `    if git -c safe.directory='*' -C "$d" rev-parse --git-dir >/dev/null 2>&1; then`,
          `      { git -c safe.directory='*' -C "$d" ls-files -z -co --exclude-standard | tr '\\0' '\\n' | awk -v p="$d/" '{ print p $0 }'; find "$g" \\( -type f -o -type l \\); } | tr '\\n' '\\0' | xargs -0 stat -c "$F" 2>/dev/null`,
          `    else`,
          `      find "$d" ${prune} ${files}`,
          `    fi`,
          `  done`,
          `  true`,
          `else`,
          `  ${all}`,
          `fi`,
        ]
      : [all]),
  ].join("\n");
};

/** What the sandbox holds under `root` that the selection takes. */
const manifest = <E, R>(
  transport: WorkspaceTransport<E, R>,
  root: string,
  selection: WorkspaceSelection,
) =>
  Effect.gen(function* () {
    const output = yield* transport.run(["sh", "-c", listing(root, selection)]);
    if (output.exitCode !== 0) {
      return yield* Effect.fail(
        transport.fail(
          `Workspace listing exited ${output.exitCode}: ${output.stderr.trim().slice(0, 500)}`,
        ),
      );
    }
    const listed = new Map<string, Listed>();
    const excluded = new Set(selection.exclude);
    const [clock, ...lines] = output.stdout.split("\n");
    // A change time has whole seconds, so a file changed in the second it was
    // listed in could change again unseen. It is recorded as unknown, and the
    // next listing copies it again.
    const now = Number(clock);
    for (const line of lines) {
      const [type, ctime, size, ...name] = line.split("|");
      if (type === undefined || ctime === undefined || size === undefined || name.length === 0) {
        continue;
      }
      // git names a repository inside another by its directory.
      if (type === "directory") continue;
      const path = name.join("|").replace(/^(\.\/)+/, "");
      // git lists a repository's files itself, excluded directories included.
      if (excluded.size > 0 && path.split("/").some((part) => excluded.has(part))) continue;
      listed.set(path, {
        ctime: Number(ctime) >= now ? -1 : Number(ctime),
        size: Number(size),
        path,
      });
    }
    return [...listed.values()];
  });

/** Copy what changed in the sandbox into the store. */
export const pullWorkspace = <E, R>(
  transport: WorkspaceTransport<E, R>,
  store: WorkspaceStore,
  root: string,
  selection: WorkspaceSelection,
): Effect.Effect<void, E, R> =>
  Effect.gen(function* () {
    const listed = yield* manifest(transport, root, selection);
    const stored = new Map((yield* store.list).map((file) => [file.path, file]));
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
      if (!present.has(path)) yield* store.remove(path, false);
    }
    if (changed.length === 0) return;
    const reader = makeTarReader(store, new Map(changed.map((file) => [file.path, file.ctime])));
    yield* transport.archive(root, changed, reader.push);
  });

/** Make the sandbox's directory what the store holds. */
export const pushWorkspace = <E, R>(
  transport: WorkspaceTransport<E, R>,
  store: WorkspaceStore,
  root: string,
  selection: WorkspaceSelection,
): Effect.Effect<void, E, R> =>
  Effect.gen(function* () {
    const removed = yield* store.tombstones;
    // In batches: one command's arguments are limited.
    for (let offset = 0; offset < removed.length; offset += 500) {
      yield* transport.run([
        "sh",
        "-c",
        'cd "$0" 2>/dev/null && rm -f -- "$@"; true',
        root,
        ...removed.slice(offset, offset + 500),
      ]);
    }
    if ((yield* store.list).length > 0) yield* transport.extract(root, tarOf(store));
    // Record what the sandbox now has, so the next pull copies only what changes after.
    const listed = yield* manifest(transport, root, selection);
    yield* store.settled(new Map(listed.map((file) => [file.path, file.ctime])));
  });
