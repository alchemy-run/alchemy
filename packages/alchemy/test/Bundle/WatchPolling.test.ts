import { fstatSync } from "node:fs";
import { describe, expect, it } from "@alchemy.run/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Bundle from "@/Bundle/Bundle";

// #3769: on macOS rolldown's native watcher holds a directory handle for every
// watched directory and each of its ancestors. `ALCHEMY_WATCH_POLLING=1` makes
// `Bundle.watch` poll instead, holding none.

/** Open file descriptors that are directories. */
const openDirectories = Effect.sync(() => {
  let count = 0;
  for (let fd = 0; fd < 65_536; fd++) {
    try {
      if (fstatSync(fd).isDirectory()) count++;
    } catch {
      // not open
    }
  }
  return count;
});

/** A project whose entry imports a module from a subdirectory. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-watch-polling-" });
  yield* fs.makeDirectory(path.join(root, "lib", "deep"), { recursive: true });
  yield* fs.writeFileString(
    path.join(root, "lib", "deep", "value.ts"),
    `export const value = "v1";\n`,
  );
  const entry = path.join(root, "entry.ts");
  yield* fs.writeFileString(entry, `export { value } from "./lib/deep/value.ts";\n`);
  return { root, entry, value: path.join(root, "lib", "deep", "value.ts") };
});

/**
 * Starts watching, waits for the first build, and returns how many directory
 * handles the watch added, plus a way to wait for the next build's output.
 */
const watchProject = (polling: boolean) =>
  Effect.gen(function* () {
    const { root, entry, value } = yield* makeProject;
    const before = yield* openDirectories;
    const builds: string[] = [];
    const first = yield* Deferred.make<void>();
    const second = yield* Deferred.make<string>();
    yield* Bundle.watch({ input: entry, cwd: root }).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event._tag === "Error") return yield* Effect.die(event.error);
          if (event._tag !== "Success") return;
          const content = event.output.files[0].content;
          builds.push(typeof content === "string" ? content : new TextDecoder().decode(content));
          if (builds.length === 1) yield* Deferred.succeed(first, undefined);
          if (builds.length === 2) yield* Deferred.succeed(second, builds[1]);
        }),
      ),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: polling ? { ALCHEMY_WATCH_POLLING: "1" } : {} }),
        ),
      ),
      Effect.forkScoped,
    );
    yield* Deferred.await(first);
    // Native watches register asynchronously after the build.
    yield* Effect.sleep("1 second");
    const held = (yield* openDirectories) - before;
    return { held, value, next: Deferred.await(second) };
  });

describe("Bundle.watch with ALCHEMY_WATCH_POLLING", { tags: ["unit"] }, () => {
  it.live(
    "polls: holds no directory handles and still rebuilds on a change",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { held, value, next } = yield* watchProject(true);
        // `<= 0`: handles a previous watcher released late don't count. On
        // Linux native watching (inotify) holds no directory handles either,
        // so only macOS catches the option being ignored; the rebuild check
        // below runs everywhere.
        expect(held).toBeLessThanOrEqual(0);

        yield* fs.writeFileString(value, `export const value = "v2";\n`);
        expect(yield* next.pipe(Effect.timeout("10 seconds"))).toContain(`"v2"`);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { exclusive: true, timeout: 30_000 },
  );

  // The contrast that makes the polling assertion meaningful: on macOS the
  // native watcher holds the project's directories and their ancestors.
  it.live.skipIf(process.platform !== "darwin")(
    "native watching holds directory handles on macOS",
    () =>
      Effect.gen(function* () {
        const { held } = yield* watchProject(false);
        expect(held).toBeGreaterThan(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { exclusive: true, timeout: 30_000 },
  );
});
