import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Where a bundle of files (a skill, a plugin) comes from. */
export interface BundleSource {
  readonly dir?: string;
  readonly files?: Record<string, string>;
}

/** One file of a bundle: its path from the bundle's root, and its bytes. */
export type BundleFile = readonly [name: string, bytes: Uint8Array];

/** The bundle's files, read from `dir` or taken from `files`, sorted by path. */
export const readBundle = Effect.fn(function* (source: BundleSource) {
  const contents: Array<BundleFile> = [];
  if (source.files !== undefined) {
    const encoder = new TextEncoder();
    for (const [name, content] of Object.entries(source.files)) {
      contents.push([name.replace(/^\.?\//, ""), encoder.encode(content)]);
    }
  } else if (source.dir !== undefined) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const names = yield* fs.readDirectory(source.dir, { recursive: true });
    for (const name of names) {
      const full = path.join(source.dir, name);
      const stat = yield* fs.stat(full);
      if (stat.type !== "File") continue;
      contents.push([name.split(path.sep).join("/"), yield* fs.readFile(full)]);
    }
  }
  return contents.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
});

/** One hash over every file's path and content. */
export const hashBundle = Effect.fn(function* (contents: ReadonlyArray<BundleFile>) {
  const digests = yield* Effect.forEach(contents, ([name, bytes]) =>
    Effect.map(sha256(bytes), (digest) => `${name}:${digest}`),
  );
  return yield* sha256(digests.join("\n"));
});
