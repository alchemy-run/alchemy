/**
 * The places code mode programs run on Cloudflare.
 *
 * @module
 */
import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { WorkerLoader } from "@alchemy.run/cloudflare/Workers/WorkerLoader";
import type { CodemodeRemote } from "@earendil-works/pi-codemode";
import type { RpcCallError } from "alchemy/Rpc";
import type { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CodeModeError, Eval, quickJSEvaluator, type Evaluation } from "../CodeMode.ts";

const load = <A>(run: () => Promise<A>): Effect.Effect<A, CodeModeError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new CodeModeError({
        message:
          cause !== null && typeof cause === "object" && "message" in cause
            ? String(cause.message)
            : String(cause),
        cause,
      }),
  });

/** Which of Cloudflare's hosted models answers, and with what parameters. */
/**
 * Run code mode programs in a QuickJS VM on the Durable Object's own
 * thread. A program that computes without calling a tool blocks the object
 * until it calls one or spends its `interruptBudget`, so keep programs to
 * glue code. The VM is deterministic, so on Pi a program resumes after a
 * restart.
 *
 * **Example:** Code mode in a Durable Object
 * ```typescript
 * const CodeModeLive = AI.CodeModeAsync.pipe(Layer.provide(AICloudflare.EvalQuickJS()));
 * ```
 *
 * @layer
 * @provides AI.Eval
 */
export const EvalQuickJS = (
  options: { readonly timeoutMs?: number; readonly interruptBudget?: number } = {},
): Layer.Layer<Eval> =>
  Layer.succeed(
    Eval,
    quickJSEvaluator(
      load(async () => {
        const { createInlineCodemodeSandbox } =
          await import("@earendil-works/pi-codemode/cloudflare");
        return createInlineCodemodeSandbox({
          timeoutMs: options.timeoutMs ?? 60_000,
          interruptBudget: options.interruptBudget ?? 50_000,
        });
      }),
    ),
  );

export interface EvalWorkerLoaderOptions {
  /**
   * The `worker_loader` binding the Worker gets.
   * @default "CODEMODE"
   */
  readonly name?: string;
  /**
   * Deadline of one program, including the time its tools take.
   * @default 60000
   */
  readonly timeoutMs?: number;
  /**
   * Compatibility date of the loaded isolate.
   * @default "2026-01-28"
   */
  readonly compatibilityDate?: string;
}

/**
 * Run code mode programs in an isolate of their own, loaded with a
 * `worker_loader` binding. The program is the isolate's code and runs on
 * V8 directly. The isolate has no network (`globalOutbound: null`), no
 * bindings, and no state: a tool call is the only way out, and it comes
 * back to this Worker.
 *
 * A program's call is given up at `timeoutMs`. Programs do not resume
 * after a restart; for that, use a QuickJS evaluator.
 *
 * The script is a module of its own in the isolate, so a script that
 * throws fails with the error's message and the frames of its stack that
 * are in the script, by the script's own lines.
 *
 * **Example:** Code mode in a loaded isolate
 * ```typescript
 * const CodeModeLive = AI.CodeModeEffect.pipe(Layer.provide(AICloudflare.EvalWorkerLoader()));
 * ```
 *
 * @layer
 * @provides AI.Eval
 */
export const EvalWorkerLoader = (
  options: EvalWorkerLoaderOptions = {},
): Layer.Layer<Eval, never, Worker | WorkerEnvironment> =>
  Layer.effect(
    Eval,
    Effect.gen(function* () {
      const loader = yield* WorkerLoader(options.name ?? "CODEMODE");
      const timeoutMs = options.timeoutMs ?? 60_000;
      return {
        run: (script, tools) =>
          Effect.gen(function* () {
            const source = scriptModule(script);
            // The same program loads the same isolate.
            const id = yield* load(() => digest(`${ISOLATE_MODULE}\n${source}`));
            const isolate = yield* loader.get(id, () => ({
              compatibilityDate: options.compatibilityDate ?? "2026-01-28",
              mainModule: "program.js",
              modules: { "program.js": ISOLATE_MODULE, [SCRIPT_FILE]: source },
              env: {},
              globalOutbound: null,
            }));
            const call = async (tool: string, args: unknown): Promise<CallOutcome> => {
              const execute = tools[tool];
              if (execute === undefined) return { ok: false, message: `Unknown tool ${tool}` };
              try {
                return { ok: true, value: await execute(args) };
              } catch (cause) {
                return { ok: false, message: messageOf(cause) };
              }
            };
            // A program that does not compile fails where the isolate loads.
            return yield* isolate
              .getEntrypoint<ProgramIsolate>()
              .run(call)
              .pipe(
                Effect.catch((error) =>
                  Effect.succeed<Evaluation>({
                    ok: false,
                    message: messageOf(error.cause),
                    output: [],
                  }),
                ),
                Effect.timeoutOrElse({
                  duration: timeoutMs,
                  orElse: () =>
                    Effect.succeed<Evaluation>({
                      ok: false,
                      message: `The program ran longer than ${timeoutMs} ms.`,
                      output: [],
                    }),
                }),
              );
          }),
      };
    }),
  );

export interface EvalQuickJSWorkerLoaderOptions extends EvalWorkerLoaderOptions {
  /**
   * Interrupt polls a program may spend computing without calling a tool,
   * roughly 10,000 per second of CPU on Cloudflare.
   * @default 50000
   */
  readonly interruptBudget?: number;
  /**
   * Memory the VM may allocate in the isolate (128 MB in total).
   * @default 64 MB
   */
  readonly memoryLimitBytes?: number;
}

/**
 * Run code mode programs in a QuickJS VM inside an isolate of its own,
 * loaded with a `worker_loader` binding. The VM keeps a long program off
 * the Durable Object's thread, counts its steps and memory, and is
 * deterministic, so on Pi a program resumes after a restart. It
 * interprets the program, so it is slower than `EvalWorkerLoader`.
 *
 * **Example:** A QuickJS VM in a loaded isolate
 * ```typescript
 * const CodeModeLive = AI.CodeModeAsync.pipe(
 *   Layer.provide(AICloudflare.EvalQuickJSWorkerLoader()),
 * );
 * ```
 *
 * @layer
 * @provides AI.Eval
 */
export const EvalQuickJSWorkerLoader = (
  options: EvalQuickJSWorkerLoaderOptions = {},
): Layer.Layer<Eval, never, Worker | WorkerEnvironment> =>
  Layer.effect(
    Eval,
    Effect.gen(function* () {
      const loader = yield* WorkerLoader(options.name ?? "CODEMODE");
      const interruptBudget = options.interruptBudget ?? 50_000;
      const memoryLimitBytes = options.memoryLimitBytes ?? 64 * 1024 * 1024;
      return quickJSEvaluator(
        Effect.gen(function* () {
          const [
            { RemoteCodemodeSandbox, cloudflareQuickJSWasm },
            { ISOLATE_MODULE, ISOLATE_VERSION },
          ] = yield* load(() =>
            Promise.all([
              import("@earendil-works/pi-codemode/cloudflare"),
              import("../internal/codemode-isolate.generated.ts"),
            ]),
          );
          const isolate = yield* loader.get(
            `${ISOLATE_VERSION}-${interruptBudget}-${memoryLimitBytes}`,
            () => ({
              compatibilityDate: options.compatibilityDate ?? "2026-01-28",
              mainModule: "codemode.js",
              modules: {
                "codemode.js": ISOLATE_MODULE,
                // The Worker's compiled module: isolates cannot compile wasm.
                "quickjs.wasm": { wasm: cloudflareQuickJSWasm as WebAssembly.Module },
              },
              // The limits are the isolate's, whatever a client asks for.
              env: {
                MAX_INTERRUPT_BUDGET: interruptBudget,
                MAX_MEMORY_LIMIT_BYTES: memoryLimitBytes,
              },
              globalOutbound: null,
            }),
          );
          return new RemoteCodemodeSandbox({
            timeoutMs: options.timeoutMs ?? 60_000,
            interruptBudget,
            memoryLimitBytes,
            // The sandbox is not Effect code: it calls the isolate's own entrypoint, which answers with promises.
            remote: () => isolate.getEntrypoint().raw as unknown as CodemodeRemote,
          });
        }),
      );
    }),
  );

/** How a tool call ended, as it crosses back into the isolate. */
type CallOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string };

/** The entrypoint of `ISOLATE_MODULE`, as the binding's stub gives it. */
interface ProgramIsolate {
  readonly run: (
    call: (tool: string, args: unknown) => Promise<CallOutcome>,
  ) => Effect.Effect<Evaluation, RpcCallError>;
}

const messageOf = (cause: unknown): string =>
  cause !== null && typeof cause === "object" && "message" in cause
    ? String(cause.message)
    : String(cause);

const digest = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The module a script is, which its frames in a stack are reported under. */
const SCRIPT_FILE = "script.js";

/**
 * A script as a module of its own: the body of an async function over
 * `tools`, `console` and `text`, starting on the module's first line, so
 * line N of the module is line N of the script.
 */
const scriptModule = (script: string): string =>
  `export default async (tools, console, text) => {${script}\n}\n`;

/**
 * The isolate's main module, the same for every script: its entrypoint
 * runs the script with each tool call going back through `call`. A script
 * that throws fails with the error's message and the frames of its stack
 * that are in the script.
 */
const ISOLATE_MODULE = String.raw`import { WorkerEntrypoint } from "cloudflare:workers";
import __alchemyScript from "./${SCRIPT_FILE}";
const __alchemyShow = (value) => {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};
export default class extends WorkerEntrypoint {
  async run(__alchemyCall) {
    const __alchemyOutput = [];
    const text = (value) => { __alchemyOutput.push(__alchemyShow(value)); };
    const console = Object.fromEntries(["log", "info", "warn", "error", "debug"].map((level) => [
      level,
      (...values) => { __alchemyOutput.push(values.map(__alchemyShow).join(" ")); },
    ]));
    const tools = new Proxy({}, {
      get: (_target, name) =>
        typeof name !== "string" || name === "then"
          ? undefined
          : async (args) => {
              const outcome = await __alchemyCall(name, args === undefined ? {} : args);
              if (outcome.ok) return outcome.value;
              throw new Error(outcome.message);
            },
    });
    try {
      const value = await __alchemyScript(tools, console, text);
      return {
        ok: true,
        value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)),
        output: __alchemyOutput,
      };
    } catch (error) {
      const thrown = error !== null && typeof error === "object";
      const message = thrown && typeof error.message === "string" ? error.message : String(error);
      const frames = thrown && typeof error.stack === "string"
        ? error.stack.split("\n").filter((line) => /^\s+at .*\b${SCRIPT_FILE.replace(".", "\\.")}:\d+:\d+\)?\s*$/.test(line))
        : [];
      return { ok: false, message: [message, ...frames].join("\n"), output: __alchemyOutput };
    }
  }
}
`;
