import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { PlatformServices } from "@/Util/PlatformServices.ts";
import { nodePath, nodeSupportsDevMode } from "../nodeProbe.ts";

const CLI = fileURLToPath(new URL("../../bin/cli.js", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures", import.meta.url));

/** Elements of a filled array that take about 100 MB of heap. */
const HUNDRED_MB = 12_500_000;

/**
 * Each evaluation of the stack module reports its process and the version it
 * saw, and holds `ballast`, heap that stays for as long as the module does.
 * `pinned` elements are allocated once per process, whatever the reloads:
 * the size the process starts at.
 */
const stackSource = (pinned: number) => `
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ballast, version } from "./version.ts";

(globalThis as { pinned?: unknown }).pinned ??= new Array(${pinned}).fill(0);
console.error(\`GENERATION pid=\${process.pid} version=\${version} ballast=\${ballast.length}\`);

export default Alchemy.Stack(
  "CliDevReloadMemory",
  { providers: Layer.empty, state: Alchemy.localState() },
  Effect.succeed({ version }),
);
`;

/**
 * Runs the real `alchemy dev` under Node in a project inside this package
 * (the loader only reloads files under the working directory, and the stack
 * must resolve `alchemy`), and returns the process each generation ran in.
 */
const versionSource = (version: number, ballast: number) =>
  `export const version = ${version};\nexport const ballast = new Array(${ballast}).fill(version);\n`;

const devGenerations = (options: {
  readonly count: number;
  /** Array elements each generation leaves behind. */
  readonly ballast: number;
  /** Array elements the process holds from its first generation on. */
  readonly pinned?: number;
  readonly env?: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-dev-reload-home-" });
    const project = yield* fs.makeTempDirectoryScoped({
      directory: FIXTURES,
      prefix: ".dev-reload-",
    });
    const versionFile = path.join(project, "version.ts");
    yield* fs.writeFileString(
      path.join(project, "alchemy.run.ts"),
      stackSource(options.pinned ?? 0),
    );
    yield* fs.writeFileString(versionFile, versionSource(1, options.ballast));
    const handle = yield* ChildProcess.make(nodePath!, [CLI, "dev", "--stage", "cli_dev_reload"], {
      cwd: project,
      env: {
        ALCHEMY_HOME: home,
        NO_COLOR: "1",
        CI: "1",
        // The Bun test runner's markers must not select Bun for the exec child.
        npm_execpath: "",
        npm_config_user_agent: "",
        ...options.env,
      },
      extendEnv: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      killSignal: "SIGINT",
      forceKillAfter: "5 seconds",
    });
    const chunks: string[] = [];
    yield* Stream.merge(handle.stdout, handle.stderr).pipe(
      Stream.decodeText,
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          chunks.push(chunk);
        }),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    const output = () => chunks.join("");
    /**
     * The pid of the process that ran the stack at `version`, once that run
     * has finished: the watcher only watches a generation's files after its
     * import, so a save made any earlier is missed.
     */
    const generation = (version: number) =>
      Effect.sync(() =>
        output().match(
          new RegExp(`GENERATION pid=(\\d+) version=${version}\\b[^]*\\{ version: ${version} \\}`),
        ),
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced(Duration.millis(200)),
          until: (match) => match !== null,
          times: 450,
        }),
        Effect.flatMap((match) =>
          match === null
            ? Effect.fail(new Error(`version ${version} never ran:\n${output()}`))
            : Effect.succeed(Number(match[1])),
        ),
      );
    const pids = [yield* generation(1)];
    for (let version = 2; version <= options.count; version++) {
      yield* fs.writeFileString(versionFile, versionSource(version, options.ballast));
      pids.push(yield* generation(version));
    }
    return { pids, output: output() };
  }).pipe(Effect.scoped, Effect.provide(PlatformServices));

// Node cannot evict an evaluated ES module, so every reload leaves the
// previous generation's modules on the heap for the life of the process.
describe("alchemy dev reload memory under node", { tags: ["unit", "local"] }, () => {
  it.live.skipIf(!nodeSupportsDevMode)(
    "reloads stay in one process until the heap they leave behind passes the limit",
    () =>
      Effect.gen(function* () {
        // Each generation leaves about 100 MB behind. Growth is counted from
        // the first reload, so the limit is passed at the reload to version 4.
        const { pids, output } = yield* devGenerations({
          count: 4,
          ballast: HUNDRED_MB,
          env: { ALCHEMY_DEV_RELOAD_HEAP_MB: "150" },
        });
        expect(pids[1]).toBe(pids[0]);
        expect(pids[2]).toBe(pids[0]);
        expect(pids[3]).not.toBe(pids[0]);
        expect(output.match(/Restarting the dev process to release memory/g)).toHaveLength(1);
      }),
    { timeout: 240_000 },
  );

  it.live.skipIf(!nodeSupportsDevMode)(
    "reloads under the default limit stay in one process",
    () =>
      Effect.gen(function* () {
        const { pids, output } = yield* devGenerations({ count: 4, ballast: HUNDRED_MB });
        expect(new Set(pids).size).toBe(1);
        expect(output).not.toContain("Restarting the dev process");
      }),
    { timeout: 240_000 },
  );

  // A process whose heap starts out past half of V8's limit is that size
  // again after a restart: restarting on size would restart on every reload.
  it.live.skipIf(!nodeSupportsDevMode)(
    "a process that starts out near the heap limit still reloads in place",
    () =>
      Effect.gen(function* () {
        const { pids, output } = yield* devGenerations({
          count: 4,
          ballast: 0,
          pinned: 4 * HUNDRED_MB,
          env: { NODE_OPTIONS: "--max-old-space-size=600" },
        });
        expect(new Set(pids).size).toBe(1);
        expect(output).not.toContain("Restarting the dev process");
      }),
    { timeout: 240_000 },
  );
});
