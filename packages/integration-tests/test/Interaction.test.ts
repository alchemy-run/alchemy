import { symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect, it } from "@alchemy.run/test";
import {
  Interaction,
  layerNonInteractive,
  select,
  success,
  type TerminalOptions,
} from "alchemy/Interaction";
import { nodeLoaderArgs } from "alchemy/Util/Node";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Stream from "effect/Stream";
import { nodePath, nodeSupportsDevMode } from "./nodeProbe.ts";

class CaptureStream extends PassThrough {
  readonly columns = 80;
  readonly rows = 24;
  readonly isTTY = false;
  output = "";

  constructor() {
    super();
    this.on("data", (chunk) => {
      this.output += chunk.toString();
    });
  }
}

const nonInteractive = (stderr: CaptureStream) => layerNonInteractive({ stderr });

it.effect(
  "prints plain status lines and fails prompts typed",
  () => {
    const stderr = new CaptureStream();
    return Effect.gen(function* () {
      const interaction = yield* Interaction;
      yield* interaction.output.info({ message: "plain info", detail: "extra" });
      yield* success("plain success");
      const failure = yield* Effect.flip(interaction.prompt.confirm({ message: "proceed?" }));
      expect(failure._tag).toBe("NonInteractiveTerminal");
      const selection = yield* Effect.flip(select({ message: "pick", options: [] }));
      expect(selection._tag).toBe("NonInteractiveTerminal");
      const lines = stderr.output.split("\n");
      expect(lines[0]).toContain("plain info");
      expect(lines[0]).toContain("· extra");
      expect(lines[1]).toContain("plain success");
    }).pipe(Effect.provide(nonInteractive(stderr)));
  },
  { tags: ["unit", "local"] },
);

it.effect(
  "task prints a start line and settles with a status line",
  () => {
    const stderr = new CaptureStream();
    return Effect.gen(function* () {
      const interaction = yield* Interaction;
      yield* interaction.task({ label: "working", detail: "step" }, Effect.void);
      const failed = yield* Effect.result(
        interaction.task({ label: "breaking" }, Effect.fail("boom")),
      );
      expect(failed._tag).toBe("Failure");
      const lines = stderr.output.trimEnd().split("\n");
      expect(lines[0]).toContain("working");
      expect(lines[0]).toContain("· step");
      expect(lines[1]).toContain("working");
      expect(lines[2]).toContain("breaking");
      expect(lines[3]).toContain("breaking");
    }).pipe(Effect.provide(nonInteractive(stderr)));
  },
  { tags: ["unit", "local"] },
);

// The regression this pins: spawned dev children carry NO interaction
// services at all, so the vite child runner's entire module graph must load
// under node (the same dev-mode loader `ViteChild.ts` spawns it with) and
// proceed to config resolution — the original bug was an eager terminal-renderer import
// killing every `runtime: "node"` dev child at startup.
it.live.skipIf(!nodeSupportsDevMode)(
  "the vite child runner's module graph loads under node",
  () =>
    Effect.gen(function* () {
      const runner = fileURLToPath(
        new URL("../../cloudflare/src/Workers/ViteChildRunner.ts", import.meta.url),
      );
      const handle = yield* ChildProcess.make(nodePath!, [...nodeLoaderArgs(runner), runner], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { NO_COLOR: "1" },
        extendEnv: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        killSignal: "SIGKILL",
      });
      const [stdout, stderr] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText,
            Stream.runCollect,
            Effect.map((chunks) => chunks.join("")),
          ),
          handle.stderr.pipe(
            Stream.decodeText,
            Stream.runCollect,
            Effect.map((chunks) => chunks.join("")),
          ),
          // Exit code is irrelevant — with no stdin config the runner is
          // EXPECTED to fail; what matters is WHERE it fails.
          handle.exitCode,
        ],
        { concurrency: 3 },
      );
      const combined = `${stdout}\n${stderr}`;
      expect(combined).not.toContain("Unknown file extension");
      expect(combined).not.toContain("ERR_MODULE_NOT_FOUND");
      // Reaching environment/config resolution proves the whole module
      // graph (auth providers, credentials, vite loader) parsed under node.
      expect(combined).toContain("ALCHEMY_RPC_SERVER_ENVIRONMENT");
    }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
  { tags: ["unit", "local"], timeout: 60_000 },
);

const require = createRequire(import.meta.url);

it.effect(
  "emitted Interaction.d.ts type-checks without Node globals (types: [] and skipLibCheck: false)",
  () =>
    Effect.gen(function* () {
      // Ensure standard Node process streams remain assignable to TerminalOptions.
      const nodeOptions: TerminalOptions = {
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
      };
      expect(nodeOptions.stdout).toBe(process.stdout);

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
      const alchemyRoot = path.join(repoRoot, "packages", "alchemy");
      const tscBin = path.join(
        path.dirname(require.resolve("typescript/package.json")),
        "bin",
        "tsc",
      );
      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-interaction-dts-" });
      symlinkSync(
        path.join(alchemyRoot, "node_modules"),
        path.join(workDir, "node_modules"),
        "junction",
      );
      const dtsDir = path.join(workDir, "dts");
      const emitConfig = path.join(workDir, "tsconfig.emit.json");
      const browserFile = path.join(workDir, "browser.ts");
      const browserConfig = path.join(workDir, "tsconfig.browser.json");

      const runTsc = (args: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make(process.execPath, [tscBin, ...args], {
            cwd: repoRoot,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          });
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              handle.stdout.pipe(
                Stream.decodeText,
                Stream.runCollect,
                Effect.map((chunks) => chunks.join("")),
              ),
              handle.stderr.pipe(
                Stream.decodeText,
                Stream.runCollect,
                Effect.map((chunks) => chunks.join("")),
              ),
              handle.exitCode,
            ],
            { concurrency: 3 },
          );
          return { exitCode, output: `${stdout}\n${stderr}`.trim() };
        });

      yield* fs.writeFileString(
        emitConfig,
        JSON.stringify(
          {
            extends: path.join(repoRoot, "tsconfig.base.json"),
            compilerOptions: {
              noEmit: false,
              declaration: true,
              emitDeclarationOnly: true,
              outDir: dtsDir,
              rootDir: path.join(alchemyRoot, "src"),
              module: "Preserve",
              moduleResolution: "Bundler",
              target: "ESNext",
              jsx: "react-jsx",
              lib: ["DOM", "DOM.Iterable", "ES2023"],
              composite: false,
            },
            files: [path.join(alchemyRoot, "src", "Interaction.ts")],
          },
          null,
          2,
        ),
      );

      const emit = yield* runTsc(["-p", emitConfig, "--pretty", "false"]);
      expect(emit.output).toBe("");
      expect(emit.exitCode).toBe(0);

      const dtsContent = yield* fs.readFileString(path.join(dtsDir, "Interaction.d.ts"));
      expect(dtsContent).not.toContain("NodeJS.");

      yield* fs.writeFileString(
        browserFile,
        [
          `export type { Interaction, NonInteractiveOptions, TerminalOptions } from ${JSON.stringify(path.join(dtsDir, "Interaction.d.ts"))};`,
          `export const timerId: number = setTimeout(() => {}, 0);`,
        ].join("\n") + "\n",
      );
      yield* fs.writeFileString(
        browserConfig,
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              lib: ["ES2022", "DOM", "DOM.Iterable"],
              module: "ESNext",
              moduleResolution: "Bundler",
              types: [],
              strict: true,
              skipLibCheck: false,
              noEmit: true,
            },
            files: [browserFile],
          },
          null,
          2,
        ),
      );

      const browserCheck = yield* runTsc(["-p", browserConfig, "--noEmit", "--pretty", "false"]);
      expect(browserCheck.output).toBe("");
      expect(browserCheck.exitCode).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(PlatformServices)),
  { tags: ["unit", "local"], timeout: 60_000 },
);
