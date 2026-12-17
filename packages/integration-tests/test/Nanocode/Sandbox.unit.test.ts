import * as AI from "@alchemy.run/ai";
import { CodingTools, HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Editor, EditorLive, model, Scripted, file } from "./fixtures/Editor.ts";

describe("Nanocode sandboxes", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect(
    "coding tools share a workspace until its session is deleted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "nanocode-sandboxes-" });
        const sandboxes = Layer.succeed(AI.Sandboxes, {
          open: (key) =>
            Effect.gen(function* () {
              const cwd = path.join(root, key);
              yield* fs.makeDirectory(cwd, { recursive: true });
              return {
                exec: (command) =>
                  Effect.sync(() => {
                    const child = Bun.spawnSync(
                      typeof command === "string" ? ["sh", "-c", command] : [...command],
                      {
                        cwd,
                        env: { HOME: cwd, PATH: process.env.PATH },
                      },
                    );
                    return {
                      exitCode: child.exitCode,
                      stdout: child.stdout.toString(),
                      stderr: child.stderr.toString(),
                    };
                  }),
                start: () => Effect.die("Unexpected background command"),
              } satisfies AI.SandboxHandle;
            }),
          suspend: () => Effect.void,
          remove: (key) => fs.remove(path.join(root, key), { recursive: true, force: true }),
        });
        const live = Layer.mergeAll(
          HarnessLive,
          CodingTools,
          AI.DefaultModel(Scripted),
          RuntimeContext.phantom,
        ).pipe(Layer.provideMerge(Layer.mergeAll(model, sandboxes, SqliteStorage(":memory:"))));
        yield* Effect.gen(function* () {
          const editor = yield* Editor;
          const session = editor.get("first");
          const reply = yield* session.prompt("Write and verify the status.");
          expect(JSON.parse(reply.text)).toMatchObject({ exitCode: 0, stdout: "ready" });
          const entries = (yield* session.history()).items;
          expect(
            entries.flatMap(({ item }) =>
              item.type === "tool" && !item.isError ? [item.name] : [],
            ),
          ).toEqual(["write", "edit", "read", "bash"]);
          const [first] = yield* fs.readDirectory(root);
          const second = yield* editor.get("second").prompt("Write second status.");
          expect(JSON.parse(second.text)).toMatchObject({ exitCode: 0, stdout: "second" });
          // Re-run the tool sequence in each workspace after both have been written.
          const firstAgain = yield* session.prompt("verify isolation");
          expect(JSON.parse(firstAgain.text)).toMatchObject({ exitCode: 0, stdout: "ready" });
          const secondAgain = yield* editor.get("second").prompt("verify isolation");
          expect(JSON.parse(secondAgain.text)).toMatchObject({ exitCode: 0, stdout: "second" });
          expect(yield* fs.readDirectory(root)).toHaveLength(2);
          yield* editor.delete("first");
          const remaining = yield* fs.readDirectory(root);
          expect(remaining).toHaveLength(1);
          expect(remaining).not.toContain(first);
          expect(yield* fs.readFileString(path.join(root, remaining[0]!, file))).toBe("second");
        }).pipe(Effect.provide(EditorLive.pipe(Layer.provideMerge(live))));
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    { timeout: 15000 },
  );
});
