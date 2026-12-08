import * as files from "@distilled.cloud/daytona/v2/files";
import * as info from "@distilled.cloud/daytona/v2/info";
import * as ports from "@distilled.cloud/daytona/v2/ports";
import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as processes from "@distilled.cloud/daytona/v2/processes";
import * as Toolbox from "@distilled.cloud/daytona/v2/Toolbox";
import * as Bundle from "alchemy/Bundle/Bundle";
import { findCwdForBundle, resolveMainPath } from "alchemy/Bundle/TempRoot";
import { envString } from "alchemy/RuntimeContext";
import { sha256Object } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as rolldown from "rolldown";
import { collectProcessLogs, runCommand } from "./Process.ts";
import { inSandbox } from "./Toolbox.ts";

/**
 * INTERNAL — the program a `DaytonaV2.Sandbox` with `main` runs: bundled with
 * rolldown, uploaded into the sandbox, and run with Node as a tagged v2
 * process.
 */

/** The program didn't come up: it exited, or never listened on its port. */
export class ProgramStartFailed extends Data.TaggedError("DaytonaV2.ProgramStartFailed")<{
  readonly message: string;
  readonly stdout: string;
  readonly stderr: string;
}> {}

/** What a sandbox's program is: the props that shape its bundle. */
export interface ProgramSource {
  readonly main: string;
  readonly handler?: string;
  readonly isExternal?: boolean;
  readonly build?: Bundle.BundleConfig;
}

/** The running program, as recorded in the sandbox's attributes. */
export interface ProgramState {
  /** Port the program listens on. */
  readonly port: number;
  /** Daytona v2 process ID running the program. */
  readonly processId: string;
  /** Content hash of the bundled program. */
  readonly codeHash: string;
  /** Hash of the process environment. */
  readonly envHash: string;
}

export const DEFAULT_PORT = 3000;
const FALLBACK_HOME = "/home/daytona";
const PROCESS_TAG = "alchemy-program";

/** The generated entry: a shim importing only the bootstrap and `main`. */
const makeBootstrap =
  (handler: string) =>
  (importPath: string): string =>
    `
import { bootstrap } from "@alchemy.run/daytona/v2/Bootstrap";
import { ${handler} as entrypoint } from ${JSON.stringify(importPath)};

await bootstrap(entrypoint);
`;

/**
 * Entry for the async form: serve the module's `fetch(request, env)` over
 * `node:http` on `PORT`, with `process.env` as `env`. Nothing from alchemy or
 * Effect is bundled.
 */
const makeAsyncEntry = (handler: string) => (importPath: string) =>
  `
import * as mod from ${JSON.stringify(importPath)};
import http from "node:http";
import { Readable } from "node:stream";

const app = mod[${JSON.stringify(handler)}] ?? mod.default;
const port = Number(process.env.PORT ?? 3000);

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", \`http://\${req.headers.host ?? "localhost"}\`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
          headers.append(key, v);
        }
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(url, {
        method: req.method,
        headers,
        body: hasBody ? Readable.toWeb(req) : undefined,
        duplex: hasBody ? "half" : undefined,
      });
      const response = await app.fetch(request, process.env);
      const out = Object.fromEntries(response.headers);
      // Joined into one value, several cookies would read as one. Node < 19.7
      // has no getSetCookie; the joined header above is all it can send.
      const cookies = response.headers.getSetCookie?.() ?? [];
      if (cookies.length > 0) out["set-cookie"] = cookies;
      res.writeHead(response.status, out);
      if (response.body) Readable.fromWeb(response.body).pipe(res);
      else res.end();
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end("Internal Server Error");
    }
  })
  .listen(port, "0.0.0.0");
`;

const shellQuote = (value: unknown) => `'${(envString(value) ?? "").replaceAll("'", `'\\''`)}'`;

/** The process environment as a shell file, sorted so its hash is stable. */
export const renderEnv = (env: Record<string, unknown>) =>
  Object.entries(env)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join("\n") + "\n";

/** Bundle `main` for Node, with the Daytona v2 bootstrap around an Effect program. */
export const bundleProgram = Effect.fn(function* (source: ProgramSource) {
  const virtualEntryPlugin = yield* Bundle.virtualEntryPlugin;
  const realMain = yield* resolveMainPath(source.main);
  const cwd = yield* findCwdForBundle(realMain);
  // An Effect program runs under the Daytona bootstrap; a plain `{ fetch }`
  // module (the async form) is served over `node:http`, as Archil does.
  const plugins: rolldown.RolldownPluginOption = virtualEntryPlugin(
    source.isExternal
      ? makeAsyncEntry(source.handler ?? "default")
      : makeBootstrap(source.handler ?? "default"),
  );
  const output = yield* Bundle.build(
    {
      ...source.build?.input,
      input: realMain,
      cwd,
      platform: "node",
      resolve: {
        conditionNames: [...Bundle.NODE_CONDITION_NAMES],
        ...source.build?.input?.resolve,
      },
      plugins: [source.build?.input?.plugins, plugins],
    },
    {
      ...source.build?.output,
      format: "esm",
      sourcemap: source.build?.output?.sourcemap ?? false,
      minify: source.build?.output?.minify ?? false,
      entryFileNames: "index.mjs",
    },
    source.build,
  );
  const bundled = output.files.map((file) => ({
    path: file.path,
    content:
      typeof file.content === "string" ? new TextEncoder().encode(file.content) : file.content,
  }));
  return { files: bundled, hash: (yield* sha256Object({ bundle: output.hash })).slice(0, 16) };
});

/** The hash of a process environment. */
export const envHashOf = (env: Record<string, unknown>) =>
  Effect.map(sha256Object({ env: renderEnv(env) }), (hash) => hash.slice(0, 16));

/**
 * Whether the program's process still runs. A stopped or deleted sandbox,
 * or a gone process, is not running.
 */
export const isProgramRunning = (
  sandboxId: string,
  toolboxProxyUrl: string | null | undefined,
  state: ProgramState,
) =>
  processes.getProcess({ id: state.processId }).pipe(
    inSandbox(sandboxId, toolboxProxyUrl),
    Effect.map((proc) => proc.state === "running" || proc.state === "starting"),
    Effect.catchTag(["ProcessNotFound", "NotFound", "SandboxNotRunning"], () =>
      Effect.succeed(false),
    ),
  );

/**
 * Upload the bundle and (re)start the process, unless the same bundle and
 * environment already run. Exposes the program port and returns its URL.
 */
export const deployProgram = Effect.fn(function* (input: {
  readonly id: string;
  readonly sandboxId: string;
  readonly toolboxProxyUrl: string | null | undefined;
  readonly source: ProgramSource;
  readonly port: number;
  readonly public: boolean;
  readonly env: Record<string, unknown>;
  readonly previous: ProgramState | undefined;
  readonly note: (message: string) => Effect.Effect<void>;
}) {
  const { id, sandboxId, toolboxProxyUrl, port: programPort } = input;
  const inBox = inSandbox(sandboxId, toolboxProxyUrl);
  const envFile = renderEnv(input.env);
  const envHash = yield* envHashOf(input.env);
  const { files: bundledFiles, hash } = yield* bundleProgram(input.source);

  const previous = input.previous;
  const running =
    previous !== undefined &&
    previous.codeHash === hash &&
    previous.envHash === envHash &&
    previous.port === programPort &&
    (yield* isProgramRunning(sandboxId, toolboxProxyUrl, previous));

  let processId = previous?.processId ?? "";
  if (!running) {
    const sandboxInfo = yield* info.getInfo({}).pipe(
      inBox,
      // Older toolboxes lack the handshake; any other failure is real.
      Effect.catchTag(["NotFound", "NotImplemented"], () => Effect.undefined),
    );
    const home = (sandboxInfo?.userHomeDir || sandboxInfo?.workDir || FALLBACK_HOME).replace(
      /\/$/,
      "",
    );
    const baseDir = `${home}/.alchemy/program`;
    const dir = `${baseDir}/${hash}`;
    yield* input.note(`Uploading ${id}'s program...`);
    const uploaded = yield* Toolbox.uploadFiles({
      files: [
        ...bundledFiles.map((file) => ({
          path: `${dir}/${file.path.replace(/^\.?\//, "")}`,
          content: file.content,
        })),
        { path: `${dir}/.env`, content: envFile },
      ],
    }).pipe(inBox);
    if (uploaded.errors.length > 0) {
      return yield* new ProgramStartFailed({
        message: `Failed to upload ${id}'s program files: ${uploaded.errors.join("; ")}`,
        stdout: "",
        stderr: "",
      });
    }
    yield* files.setPermissions({ path: `${dir}/.env`, mode: "600" }).pipe(inBox);

    // Replace any running alchemy-program process cleanly via tag.
    yield* processes.killProcesses({ tag: PROCESS_TAG, timeoutMs: 10_000 }).pipe(inBox);
    const started = yield* processes
      .createProcess({
        kind: "exec",
        shellCommand: `cd ${shellQuote(dir)} && set -a && . ./.env && set +a && exec node index.mjs`,
        tag: PROCESS_TAG,
        keepLogs: "until_cleanup",
      })
      .pipe(inBox);
    processId = started.id;

    // Ready once the port listens; fail with the logs if the process exits.
    yield* input.note(`Starting ${id}'s program on port ${programPort}...`);
    const ready = yield* Effect.gen(function* () {
      const proc = yield* processes.getProcess({ id: processId }).pipe(inBox);
      if (proc.state === "terminal") return "exited" as const;
      const { ports: openPorts } = yield* ports.listPorts({}).pipe(inBox);
      return openPorts.includes(programPort) ? ("listening" as const) : ("starting" as const);
    }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (state) => state !== "starting",
        times: 60,
      }),
    );
    if (ready !== "listening") {
      const logs = yield* collectProcessLogs(processId).pipe(inBox);
      // Show the end of stderr: it usually says why the program died.
      const tail = logs.stderr.trim().split("\n").slice(-20).join("\n");
      return yield* new ProgramStartFailed({
        message:
          (ready === "exited"
            ? `${id}'s program exited before listening on port ${programPort}`
            : `${id}'s program did not listen on port ${programPort} within 60 seconds`) +
          (tail === "" ? "" : `\n--- stderr ---\n${tail}`),
        stdout: logs.stdout,
        stderr: logs.stderr,
      });
    }
    // Keep only the running bundle directory.
    yield* runCommand(sandboxId, toolboxProxyUrl, {
      command: `find ${shellQuote(baseDir)} -mindepth 1 -maxdepth 1 ! -name ${shellQuote(hash)} -exec rm -rf {} +`,
      timeoutMs: 30_000,
    });
  }

  const exposed = yield* previews.setSandboxPort({
    sandbox_id: sandboxId,
    port: programPort,
    public: input.public,
  });
  return {
    url: exposed.url,
    state: {
      port: programPort,
      processId,
      codeHash: hash,
      envHash,
    } satisfies ProgramState,
  };
});
