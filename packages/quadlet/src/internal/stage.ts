import {
  listFileSystemDirectory,
  noIgnoreRules,
  parseIgnoreRules,
  walkIgnoring,
} from "alchemy/Util/Ignore";
import { sha256 } from "alchemy/Util/sha256";
import { tarGzipDirectory } from "alchemy/Util/tarGzip";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import type { HostError, Transport } from "./host.ts";
import type { UnitScope } from "./systemctl.ts";

/** Files a unit needs on its host could not be prepared, copied or removed. */
export class QuadletStageError extends Data.TaggedError("QuadletStageError")<{
  readonly path: string;
  readonly message: string;
}> {}

/** One file of a staged directory. */
export interface StageFile {
  /** Path inside the directory, `/`-separated. */
  readonly path: string;
  readonly mode: number;
  /** The content, `undefined` for a directory. */
  readonly bytes: Uint8Array | undefined;
  /** Left out of the content hash: the hash lands in a world-readable unit file. */
  readonly secret?: boolean;
}

/** What a unit needs on its host beside its file. */
export interface Staged {
  /** Directory on the host that holds the files. It is removed with the unit. */
  readonly dir: string;
  /**
   * Hash of every non-secret file. It is written into the unit file, so a change
   * to the staged content changes the file and runs the unit again.
   */
  readonly hash: string;
  /** Write the files, replacing the directory in one rename. */
  readonly write: (
    transport: Transport,
  ) => Effect.Effect<void, HostError | QuadletStageError, FileSystem.FileSystem | Path.Path>;
}

/** The directory staged files live under, outside the Quadlet directory, which the generator scans. */
export const stageRootOf = (transport: Transport, scope: UnitScope) =>
  scope === "user"
    ? transport.home.pipe(Effect.map((home) => `${home}/.local/share/alchemy/quadlet`))
    : Effect.succeed("/var/lib/alchemy/quadlet");

/** The directory a resource's staged files live in: `<root>/<kind>-<name>`. */
export const stageDirOf = (transport: Transport, scope: UnitScope, kind: string, name: string) =>
  stageRootOf(transport, scope).pipe(Effect.map((root) => `${root}/${kind}-${name}`));

const encode = (text: string) => new TextEncoder().encode(text);

const EXTRACT =
  'rm -rf -- "$1.new" && mkdir -p -- "$1.new" && tar xzf - -C "$1.new" && rm -rf -- "$1" && mv -- "$1.new" "$1"';

/** Pack files into a gzipped tar through a scratch directory on the machine that runs the deploy. */
const pack = (files: ReadonlyArray<StageFile>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "aqd-stage-" });
    for (const file of files) {
      const target = path.join(scratch, file.path);
      if (file.bytes === undefined) {
        yield* fs.makeDirectory(target, { recursive: true });
      } else {
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFile(target, file.bytes);
        yield* fs.chmod(target, file.mode);
      }
    }
    return yield* tarGzipDirectory(scratch, { preserveMode: true });
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) => new QuadletStageError({ path: "stage", message: String(error) })),
  );

/** The content hash of staged files, excluding anything secret. */
const hashFiles = (files: ReadonlyArray<StageFile>) =>
  Effect.gen(function* () {
    const lines: string[] = [];
    for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
      if (file.secret) continue;
      const digest = file.bytes === undefined ? "dir" : yield* sha256(file.bytes);
      lines.push(`${file.path}\0${file.mode & 0o777}\0${digest}`);
    }
    return yield* sha256(lines.join("\n"));
  });

/** Describe a directory of files to put on a host. Nothing is written until `write`. */
export const makeStaged = Effect.fn(function* (dir: string, files: ReadonlyArray<StageFile>) {
  const hash = yield* hashFiles(files);
  return {
    dir,
    hash,
    write: (transport) =>
      pack(files).pipe(
        Effect.flatMap((tarball) =>
          transport.exec(["sh", "-c", EXTRACT, "sh", dir], { stdin: tarball }),
        ),
        Effect.flatMap((result) =>
          result.exitCode === 0
            ? Effect.void
            : Effect.fail(
                new QuadletStageError({
                  path: dir,
                  message: `Copying files to '${dir}' exited ${result.exitCode}: ${result.stderr.trim()}`,
                }),
              ),
        ),
      ),
  } satisfies Staged;
});

/** Remove a staged directory. A missing one is not an error. */
export const removeStaged = (transport: Transport, dir: string) =>
  transport.exec(["rm", "-rf", "--", dir]).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(
            new QuadletStageError({
              path: dir,
              message: `Removing '${dir}' exited ${result.exitCode}: ${result.stderr.trim()}`,
            }),
          ),
    ),
  );

/** Whether a staged directory is on the host. */
export const stagedExists = (transport: Transport, dir: string) =>
  transport.exec(["test", "-d", dir]).pipe(Effect.map((result) => result.exitCode === 0));

/** An image build's inputs: a context directory and a Dockerfile, as on `Docker.Image`. */
export interface BuildSource {
  /**
   * Directory sent to the host, relative to where the deploy runs.
   * @default "."
   */
  context?: string;
  /**
   * A path relative to where the deploy runs, or inline content built in an
   * empty context.
   * @default `${context}/Dockerfile`
   */
  dockerfile?: string | { readonly content: string };
}

export interface ReadBuildSource {
  /** The context's files, relative to the context root. Empty for an inline Dockerfile. */
  readonly files: ReadonlyArray<StageFile>;
  /** The Dockerfile's content. */
  readonly dockerfile: Uint8Array;
}

/**
 * Read a build context the way `docker build` selects it: everything under
 * `context` that `.dockerignore` keeps, plus the Dockerfile and the ignore
 * file. Symbolic links are not followed or sent.
 */
export const readBuildSource = (source: BuildSource) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    if (typeof source.dockerfile === "object") {
      const content = source.dockerfile.content;
      return {
        files: [],
        dockerfile: yield* Effect.sync(() => encode(content)),
      } satisfies ReadBuildSource;
    }

    const root = path.resolve(source.context ?? ".");
    const dockerfile = path.resolve(source.dockerfile ?? path.join(root, "Dockerfile"));

    const ignoreFile = yield* fs
      .readFileString(path.join(root, ".dockerignore"))
      .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
    const rules =
      ignoreFile === undefined
        ? noIgnoreRules("dockerignore")
        : parseIgnoreRules(ignoreFile, "dockerignore");

    const entries = yield* walkIgnoring({
      list: yield* listFileSystemDirectory(root),
      rules,
      force: [".dockerignore"],
    });

    const files: StageFile[] = [];
    for (const entry of entries) {
      if (entry.type === "Directory") {
        files.push({ path: entry.path, mode: 0o755, bytes: undefined });
      } else if (entry.type === "File") {
        const absolute = path.join(root, entry.path);
        const info = yield* fs.stat(absolute);
        files.push({
          path: entry.path,
          mode: info.mode & 0o777,
          bytes: yield* fs.readFile(absolute),
        });
      }
    }
    return { files, dockerfile: yield* fs.readFile(dockerfile) } satisfies ReadBuildSource;
  }).pipe(
    Effect.mapError(
      (error) =>
        new QuadletStageError({
          path: typeof source.dockerfile === "string" ? source.dockerfile : (source.context ?? "."),
          message: `Cannot read the build context: ${String(error)}`,
        }),
    ),
  );

/** Credentials for one registry, written to an `auth.json` on the host and never to the unit file. */
export interface RegistryAuth {
  /** The registry's host name, such as `ghcr.io`. */
  registry: string;
  username: string;
  password: Redacted.Redacted<string>;
}

/** The `auth.json` Podman reads: base64 of `user:password` per registry. */
export const authFileOf = (auth: RegistryAuth) =>
  Effect.sync((): StageFile => ({
    path: "auth.json",
    mode: 0o600,
    secret: true,
    bytes: encode(
      JSON.stringify({
        auths: {
          [auth.registry]: {
            auth: Buffer.from(`${auth.username}:${Redacted.value(auth.password)}`).toString(
              "base64",
            ),
          },
        },
      }),
    ),
  }));
