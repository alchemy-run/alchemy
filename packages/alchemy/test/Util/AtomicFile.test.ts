import { expect, layer } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { writeFileAtomic } from "@/Util/AtomicFile.ts";

layer(NodeServices.layer)("writeFileAtomic", (it) => {
  it.effect.skipIf(process.platform === "win32")(
    "creates the temp file with the mode, before it is chmod'ed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-atomic-" });
        const target = path.join(dir, "secret.json");
        // What the temp file's mode was the moment before the chmod.
        const seen: number[] = [];
        const watched: FileSystem.FileSystem = {
          ...fs,
          chmod: (file, mode) =>
            fs.stat(file).pipe(
              Effect.tap((info) => Effect.sync(() => seen.push(info.mode & 0o777))),
              Effect.flatMap(() => fs.chmod(file, mode)),
            ),
        };
        yield* writeFileAtomic(watched, target, "{}", 0o600);
        expect(seen).toHaveLength(1);
        expect(seen[0]! & 0o077).toBe(0);
        expect((yield* fs.stat(target)).mode & 0o777).toBe(0o600);
        expect(yield* fs.readFileString(target)).toBe("{}");
      }),
    { tags: ["unit", "local"] },
  );
});
