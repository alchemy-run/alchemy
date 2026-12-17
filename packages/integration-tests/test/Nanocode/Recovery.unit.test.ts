import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

describe("External tool recovery", { tags: ["unit", "provider:nanocode"] }, () => {
  for (const mode of ["receipt", "unknown"]) {
    test.effect(
      mode === "receipt"
        ? "only interrupted charges are reconciled, independently for each tenant"
        : "a crashed charge with no receipt is never repeated",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const run = (tenant: string) =>
            Effect.sync(() => {
              const { stdout, stderr, exitCode } = Bun.spawnSync(
                [
                  process.execPath,
                  path.join(import.meta.dir, "fixtures/Crash.ts"),
                  path.join(dir, "db"),
                  mode,
                  tenant,
                ],
                { timeout: 8000 },
              );
              expect(stderr.toString()).toBe("");
              return { code: exitCode, output: stdout.toString().trim() };
            });
          const tenants = mode === "receipt" ? ["first", "second"] : ["unknown"];
          for (const tenant of tenants)
            expect(yield* run(tenant)).toEqual({ code: 23, output: "charge toolu_once" });
          expect(
            (yield* fs.readDirectory(dir)).filter((name) => name.endsWith(".toolu_once")),
          ).toHaveLength(tenants.length);
          for (const tenant of tenants) {
            const restarted = yield* run(tenant);
            expect(restarted.code).toBe(0);
            if (mode === "receipt")
              expect(restarted.output).toBe("recover charge toolu_once\nreply receipt-" + tenant);
            else expect(restarted.output).toContain("outcome unknown");
          }
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      { timeout: 20000 },
    );
  }
});
