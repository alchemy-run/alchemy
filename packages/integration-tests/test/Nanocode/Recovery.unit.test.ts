import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

describe("External tool recovery", { tags: ["unit", "provider:nanocode"] }, () => {
  for (const mode of ["receipt", "unknown"]) {
    test.effect(
      "a crashed charge is never repeated with " + mode + " outcome",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const run = Effect.sync(() => {
            const { stdout, stderr, exitCode } = Bun.spawnSync(
              [
                process.execPath,
                path.join(import.meta.dir, "fixtures/Crash.ts"),
                path.join(dir, "db"),
                mode,
              ],
              { timeout: 8000 },
            );
            expect(stderr.toString()).toBe("");
            return { code: exitCode, output: stdout.toString().trim() };
          });
          expect(yield* run).toEqual({ code: 23, output: "charge toolu_once" });
          const restarted = yield* run;
          expect(restarted.code).toBe(0);
          if (mode === "receipt")
            expect(restarted.output).toBe("recover charge toolu_once\nreply receipt-42");
          else expect(restarted.output).toContain("outcome unknown");
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      { timeout: 20000 },
    );
  }
});
