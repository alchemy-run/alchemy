import { describe, expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { hashDirectory } from "@/Command/Memo";
import { lockfileNames } from "@/Util/Lockfile";

/** A monorepo whose lockfiles sit at the root, above the hashed `apps/web`. */
const makeMonorepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-memo-lockfile-" });
  const cwd = path.join(root, "apps", "web");
  yield* fs.makeDirectory(path.join(root, ".git"));
  yield* fs.makeDirectory(cwd, { recursive: true });
  yield* fs.writeFileString(path.join(cwd, "package.json"), "{}");
  return {
    write: (name: string, content: string) => fs.writeFileString(path.join(root, name), content),
    hash: hashDirectory({ cwd }),
  };
});

describe("hashDirectory lockfiles", { tags: ["unit"] }, () => {
  it.effect("changes with every supported lockfile at the monorepo root", () =>
    Effect.gen(function* () {
      expect(lockfileNames).toContain("nub.lock");
      for (const name of lockfileNames) {
        const { write, hash } = yield* makeMonorepo;
        yield* write(name, "react 19.2.0");
        const before = yield* hash;
        yield* write(name, "react 19.2.1");
        expect(yield* hash, name).not.toBe(before);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("follows nub.lock over another lockfile beside it", () =>
    Effect.gen(function* () {
      const { write, hash } = yield* makeMonorepo;
      yield* write("nub.lock", "react 19.2.0");
      yield* write("package-lock.json", "react 19.2.0");
      const before = yield* hash;
      yield* write("package-lock.json", "react 19.2.1");
      expect(yield* hash).toBe(before);
      yield* write("nub.lock", "react 19.2.1");
      expect(yield* hash).not.toBe(before);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
