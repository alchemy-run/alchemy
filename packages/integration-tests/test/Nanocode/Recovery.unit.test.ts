import { describe, expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const unknown = /outcome (is )?unknown/;
const nested = (tenant: string, cell = "toolu_once") =>
  `The host confirmed that nested call ${cell}/code-1 (charge) completed before the interruption. Its result: receipt-${tenant} ${cell}/code-1`;

// Each case runs fixtures/Crash.ts twice on one database: the first process
// exits inside an external write after it lands, the second resumes the turn.
describe("External tool recovery", { tags: ["unit", "provider:nanocode"] }, () => {
  for (const [mode, description, call, restarted] of [
    [
      "receipt",
      "only interrupted charges are reconciled, independently for each tenant",
      "toolu_once",
      (output: string, tenant: string) =>
        expect(output).toBe("recover charge toolu_once\nreply receipt-" + tenant + " toolu_once"),
    ],
    [
      "unknown",
      "a crashed charge with no receipt is never repeated",
      "toolu_once",
      (output: string) => expect(output).toMatch(unknown),
    ],
    [
      "running",
      "a crashed charge that may still be running ends as unknown",
      "toolu_once",
      (output: string) => expect(output).toMatch(unknown),
    ],
    [
      "cell",
      "a cell's interrupted nested write is reconciled without rerunning it",
      "toolu_once/code-1",
      (output: string, tenant: string) => {
        expect(output.split("\n")[0]).toBe("recover charge toolu_once/code-1");
        expect(output).toMatch(unknown);
        expect(output).toContain(nested(tenant));
      },
    ],
    [
      "codex",
      "a Codex custom exec result keeps the failed cell output and adds the receipt",
      "toolu_once/code-1",
      (output: string, tenant: string) => {
        expect(output).toMatch(unknown);
        expect(output).toContain(nested(tenant));
      },
    ],
    [
      "cell-drift",
      "a replayed cell whose nested input changed does not repeat the write",
      "toolu_once/code-1",
      (output: string, tenant: string) => {
        expect(output.split("\n")[0]).toBe("recover charge toolu_once/code-1");
        expect(output).toContain(nested(tenant));
      },
    ],
    [
      "gemini",
      "a Gemini call with no wire ID is reconciled by its logged identity",
      "initial-0-0",
      (output: string, tenant: string) =>
        expect(output).toBe("recover charge initial-0-0\nreply receipt-" + tenant + " initial-0-0"),
    ],
    [
      "gemini-pair",
      "of two same-named Gemini calls, only the one that ran takes the receipt",
      "initial-0-0",
      (output: string, tenant: string) => {
        const [recovered, first, second, ...rest] = output.split("\n");
        expect(recovered).toBe("recover charge initial-0-0");
        expect(first).toBe("reply receipt-" + tenant + " initial-0-0");
        expect(second).toMatch(/^error: .*outcome unknown/);
        expect(rest).toEqual([]);
      },
    ],
    [
      "gemini-cell",
      "a Gemini cell with no wire ID keeps its outcome and adds the nested receipt",
      "initial-0-0/code-1",
      (output: string, tenant: string) => {
        expect(output.split("\n")[0]).toBe("recover charge initial-0-0/code-1");
        expect(output).toMatch(unknown);
        expect(output).toContain(nested(tenant, "initial-0-0"));
      },
    ],
  ] as const) {
    test.live(
      description,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const run = (tenant: string) =>
            Effect.promise(async (signal) => {
              const child = Bun.spawn(
                [
                  process.execPath,
                  path.join(import.meta.dir, "fixtures/Crash.ts"),
                  path.join(dir, "db"),
                  mode,
                  tenant,
                ],
                { timeout: 8000, signal, stdout: "pipe", stderr: "pipe" },
              );
              const [code, output, error] = await Promise.all([
                child.exited,
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
              ]);
              expect(error).toBe("");
              return { code, output: output.trim() };
            });
          const tenants = mode === "receipt" ? ["first", "second"] : [mode];
          for (const tenant of tenants)
            expect(yield* run(tenant)).toEqual({ code: 23, output: "charge " + call });
          const charged = () =>
            fs
              .readDirectory(dir)
              .pipe(Effect.map((names) => names.filter((name) => name.startsWith("db."))));
          expect(yield* charged()).toHaveLength(tenants.length);
          for (const tenant of tenants) {
            const { code, output } = yield* run(tenant);
            expect(code).toBe(0);
            expect(output).not.toMatch(/^charge /m);
            if (mode === "unknown") expect(output).not.toContain("recover");
            restarted(output, tenant);
          }
          expect(yield* charged()).toHaveLength(tenants.length);
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      { timeout: 20000 },
    );
  }
});
