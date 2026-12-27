/**
 * `AI.Harness` on Claude Code, run headless in each session's sandbox.
 *
 * @module
 */
import { CurrentCaller } from "alchemy/CapabilityGraph";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { sha256 } from "alchemy/Util/sha256";
import { shellQuote } from "alchemy/Util/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as CodingToolTags from "../CodingTools.ts";
import {
  EngineMaxTurnRequests,
  EngineTurnCancelled,
  type EngineTurnError,
  EngineTurnFailed,
  grantsOf,
  HarnessError,
  makeHarness,
  memoryValues,
  type EngineValues,
  type Engine,
  type EngineOptions,
  type EngineSession,
  type Harness as AiHarness,
  type Reply,
  type SessionEvent,
} from "../Harness.ts";
import { messageOf, resolveHostTools } from "../internal/HostTools.ts";
import { throughModel } from "../internal/turn.ts";
import type { AnyModel, ModelService } from "../Model.ts";
import { granting, Sandbox, SandboxError, Sandboxes, sandboxOf } from "../Sandbox.ts";
import type { QueuedMessage, SessionEntry, SessionItem } from "../Session.ts";
import { ThreadStateStore, threadStateStoreOf } from "../ThreadState.ts";
import { ToolCall, type ToolTagClass } from "../Tool.ts";

/** The name this harness's own tools are provided under. */
const ENGINE = "claude-code";

const native = <Self>(tag: ToolTagClass<Self, string>, tool: string): Layer.Layer<Self> =>
  tag.native(ENGINE, tool);

/**
 * A Layer for every tool in `AI.CodingTools`: Claude Code's own `Bash`,
 * `Read`, `Edit`, `Write`, `Grep` and `Glob`, which it runs itself in the
 * session's sandbox.
 *
 * @layer
 * @provides AI.Bash, AI.Read, AI.Edit, AI.Write, AI.Grep, AI.Glob
 */
export const CodingTools = Layer.mergeAll(
  native(CodingToolTags.Bash, "Bash"),
  native(CodingToolTags.Read, "Read"),
  native(CodingToolTags.Edit, "Edit"),
  native(CodingToolTags.Write, "Write"),
  native(CodingToolTags.Grep, "Grep"),
  native(CodingToolTags.Glob, "Glob"),
);

/** Options of {@link Harness}. */
export interface HarnessOptions {
  /**
   * The environment Claude Code runs with, beside the sandbox's own. It
   * says how Claude Code reaches a model.
   *
   * @default { CLAUDE_CODE_USE_BEDROCK: "1", IS_SANDBOX: "1" }: Amazon Bedrock, as the role the sandbox runs as
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * The command that runs Claude Code in the sandbox.
   * @default "claude"
   */
  readonly command?: string;
}

/** The MCP server Claude Code finds the host's tools under. */
const HOST = "host";

/** What Claude Code calls one of the host's tools. */
const hostName = (tool: string) => `mcp__${HOST}__${tool}`;

/**
 * The MCP server Claude Code starts in the sandbox for the host's tools.
 * It holds nothing: a call is written to a file, which the host reads over
 * the connection it already has to the sandbox, and the result is the file
 * the host writes back. Nothing in the sandbox can reach the host.
 */
const HOST_SERVER = `
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
const dir = path.dirname(process.argv[1]);
const tools = JSON.parse(fs.readFileSync(path.join(dir, "tools.json"), "utf8"));
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const result = (file) =>
  new Promise((resolve) => {
    const read = () => {
      try {
        const value = JSON.parse(fs.readFileSync(file, "utf8"));
        fs.rmSync(file, { force: true });
        resolve(value);
      } catch {
        setTimeout(read, 50);
      }
    };
    read();
  });
let calls = 0;
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const reply = (value) => send({ jsonrpc: "2.0", id: message.id, result: value });
  if (message.method === "initialize") {
    return reply({
      protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "${HOST}", version: "1.0.0" },
    });
  }
  if (message.method === "ping") return reply({});
  if (message.method === "tools/list") return reply({ tools });
  if (message.method === "tools/call") {
    const id = process.pid + "-" + ++calls;
    const call = { id, name: message.params.name, input: message.params.arguments ?? {} };
    const asked = path.join(dir, "req-" + fs.readFileSync(path.join(dir, "turn"), "utf8").trim());
    fs.writeFileSync(path.join(asked, id + ".tmp"), JSON.stringify(call));
    fs.renameSync(path.join(asked, id + ".tmp"), path.join(asked, id + ".json"));
    const answer = await result(path.join(dir, "res", id + ".json"));
    return reply({ content: [{ type: "text", text: answer.text }], isError: answer.isError === true });
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
});
`;

let turns = 0;

/** Where the host's tools are exchanged, beside Claude Code's own files. */
const HOST_DIR = `"$CLAUDE_CONFIG_DIR/host"`;

/** Write `text` to `file` in the sandbox, whole or not at all. */
const writing = (file: string, text: string) =>
  `printf %s '${Base64.encode(text)}' | base64 -d > ${file}.tmp && mv ${file}.tmp ${file}`;

/** A session id Claude Code accepts, the same for a name every time: a UUID. */
const uuidOf = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;

const failed = (message: string) => (cause: unknown) =>
  new HarnessError({
    message: `${message}: ${String((cause as { message?: unknown })?.message ?? cause)}`,
    cause,
  });

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { type?: unknown; text?: unknown }) =>
            block?.type === "text" && typeof block.text === "string" ? block.text : "",
          )
          .join("")
      : "";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The transcript items of one line of Claude Code's session file. */
const itemsOf = (line: string, names: Map<string, string>): ReadonlyArray<SessionItem> => {
  let entry: {
    readonly type?: string;
    readonly isMeta?: boolean;
    readonly message?: { readonly content?: unknown };
  };
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  const content = entry.message?.content;
  if (entry.isMeta === true || (entry.type !== "user" && entry.type !== "assistant")) return [];
  if (entry.type === "user") {
    if (typeof content === "string") return [{ type: "user", text: content }];
    if (!Array.isArray(content)) return [];
    return content.flatMap((block: Record<string, unknown>): ReadonlyArray<SessionItem> => {
      if (block.type === "text") return [{ type: "user", text: str(block.text) }];
      if (block.type !== "tool_result") return [];
      const callId = str(block.tool_use_id);
      return [
        {
          type: "tool",
          callId,
          name: names.get(callId) ?? "",
          output: textOf(block.content),
          isError: block.is_error === true,
        },
      ];
    });
  }
  if (!Array.isArray(content)) return [];
  const calls = content.flatMap((block: Record<string, unknown>) => {
    if (block.type !== "tool_use") return [];
    names.set(String(block.id), String(block.name));
    return [{ id: String(block.id), name: String(block.name), input: block.input }];
  });
  const text = textOf(content);
  return text === "" && calls.length === 0 ? [] : [{ type: "assistant", text, toolCalls: calls }];
};

interface Pending {
  readonly id: string;
  readonly text: string;
  readonly model: AnyModel | undefined;
  readonly done: Deferred.Deferred<Reply, EngineTurnError | HarnessError>;
}

const engine = (options: EngineOptions, harness: HarnessOptions) =>
  Effect.gen(function* () {
    const sandboxes = yield* Sandboxes;
    const captured = yield* Effect.context<never>();
    // Where each session's messages are worked through: it outlives the call that sent one.
    const scope = yield* Scope.make();
    const command = harness.command ?? "claude";
    // Claude Code runs without asking only where it is told it is in a
    // sandbox, when the sandbox's user is root.
    const env = harness.env ?? { CLAUDE_CODE_USE_BEDROCK: "1", IS_SANDBOX: "1" };

    const models = new Map<string, string>();
    // Each model as it was provided, with the middleware it lists.
    const guards = new Map<string, ModelService>();
    for (const model of options.models as ReadonlyArray<AnyModel>) {
      const service = yield* Effect.service(model as Context.Key<unknown, ModelService>);
      guards.set(model.modelName, service);
      if (service.options.id === undefined) {
        return yield* Effect.die(
          new HarnessError({
            message: `The model ${model.modelName} has no id for Claude Code to ask for. Claude Code calls the model itself: provide it with AIAWS.Model.`,
          }),
        );
      }
      models.set(model.modelName, service.options.id);
    }

    const hostTools = yield* resolveHostTools({
      engine: ENGINE,
      harness: "ClaudeCode.Harness",
      codingTools: "ClaudeCode.CodingTools",
      where: "in the session's sandbox",
      tools: options.tools,
      scope,
    });

    const base = Effect.map(Effect.context<RuntimeContext>(), (call) =>
      Context.merge(captured, call).pipe(Context.omit(Scope.Scope)),
    );

    interface State {
      readonly queue: Array<Pending>;
      working: boolean;
      /** Whether the turn that is running was asked to stop. */
      interrupted: boolean;
      /** The file the running turn's process id is in, once the turn is started in the sandbox. */
      pid: string | undefined;
      worker: Fiber.Fiber<void> | undefined;
      readonly requests: Map<string, Pending["done"]>;
      started: boolean;
      /** Whether the session was opened, with or without a message. */
      opened: boolean;
    }
    const states = new Map<string, State>();
    // Names the messages that came without a request id.
    let sequence = 0;
    const stateOf = (name: string): State => {
      let state = states.get(name);
      if (state === undefined) {
        state = {
          queue: [],
          working: false,
          interrupted: false,
          pid: undefined,
          worker: undefined,
          requests: new Map(),
          started: false,
          opened: false,
        };
        states.set(name, state);
      }
      return state;
    };

    /**
     * What is kept about a session (what it acts as), beside its other
     * files in its sandbox: a host that starts again still finds it. A
     * value is a session's when its key ends in the session's id.
     */
    const kept: Array<{
      readonly id: Effect.Effect<string>;
      readonly run: (
        line: string,
      ) => Effect.Effect<{ readonly stdout: string }, HarnessError, RuntimeContext>;
    }> = [];
    const memory = memoryValues();
    const valueFile = (key: string) =>
      `"$CLAUDE_CONFIG_DIR/values/${key.replaceAll(/[^A-Za-z0-9_-]/g, "_")}"`;
    const keeping = Effect.fn(function* (key: string) {
      for (const each of kept) if (key.endsWith(`:${yield* each.id}`)) return each;
      return undefined;
    });
    const values: EngineValues = {
      get: (key) =>
        Effect.gen(function* () {
          const known = yield* memory.get(key);
          if (known !== undefined) return known;
          const store = yield* keeping(key);
          if (store === undefined) return undefined;
          const file = yield* store.run(`cat ${valueFile(key)} 2>/dev/null`);
          if (file.stdout === "") return undefined;
          yield* memory.put(key, file.stdout);
          return file.stdout;
        }),
      put: (key, value) =>
        Effect.gen(function* () {
          yield* memory.put(key, value);
          const store = yield* keeping(key);
          if (store === undefined) return;
          yield* store.run(
            `mkdir -p "$CLAUDE_CONFIG_DIR/values" && ${writing(valueFile(key), value)}`,
          );
        }),
      delete: (key) =>
        Effect.gen(function* () {
          yield* memory.delete(key);
          const store = yield* keeping(key);
          if (store !== undefined) yield* store.run(`rm -f ${valueFile(key)}`);
        }),
    };

    const session = (name: string, session: Parameters<Engine["session"]>[1]): EngineSession => {
      const state = stateOf(name);
      const tools = hostTools.forSession(session.tools);
      const allowed = [...tools.natives, ...tools.definitions.map((tool) => hostName(tool.name))];

      const identity = sha256(name).pipe(
        Effect.map((hex) => ({ id: uuidOf(hex), key: `cc-${hex.slice(0, 40)}` })),
        Effect.cached,
      );

      /** The session's sandbox, with what its process was granted on every command. */
      const sandbox = Effect.gen(function* () {
        const { key } = yield* yield* identity;
        const handle = yield* sandboxes.open(key).pipe(Effect.mapError(failed("Sandbox")));
        return granting(sandboxOf(handle), grantsOf(options.grants, name)) as Sandbox["Service"];
      });

      /**
       * The session's sandbox as a tool's `AI.Sandbox`. It is the harness's
       * to give, as every harness's sandbox is: a tool that asks for it is
       * not held to having bound it.
       */
      const own = <A>(use: (box: Sandbox["Service"]) => Effect.Effect<A, SandboxError>) =>
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- a harness runs this where the platform's runtime context is provided
        Effect.provideService(
          Effect.flatMap(
            Effect.mapError(
              sandbox,
              (cause) =>
                new SandboxError({ operation: "open", code: "unknown", message: cause.message }),
            ),
            use,
          ),
          CurrentCaller,
          undefined,
        ) as Effect.Effect<A, SandboxError>;
      const toolSandbox: Sandbox["Service"] = {
        exec: (line, options) => own((box) => box.exec(line, options)),
        readFile: (path) => own((box) => box.readFile(path)),
        readTextFile: (path) => own((box) => box.readTextFile(path)),
        writeFile: (path, content) => own((box) => box.writeFile(path, content)),
      };

      // Claude Code's own files live beside the session's work, so they
      // are kept wherever the sandbox keeps its working directory.
      const home = `export CLAUDE_CONFIG_DIR="$PWD/.claude-code"`;
      const transcript = (id: string) => `"$CLAUDE_CONFIG_DIR"/projects/*/${id}.jsonl`;

      const run = (line: string, timeout?: number) =>
        Effect.flatMap(sandbox, (box) =>
          box
            .exec(`${home}\n${line}`, { env, ...(timeout === undefined ? {} : { timeout }) })
            .pipe(Effect.mapError(failed("Sandbox"))),
        );

      kept.push({
        id: identity.pipe(
          Effect.flatten,
          Effect.map(({ id }) => id),
        ),
        run,
      });

      const exists = Effect.gen(function* () {
        // Only a transcript that is there is remembered: the running turn may
        // be about to write the first of it.
        if (state.started) return true;
        const { id } = yield* yield* identity;
        const found = yield* run(`ls ${transcript(id)} >/dev/null 2>&1`);
        state.started = found.exitCode === 0;
        return state.started;
      });

      // A session opened without a message has no transcript yet: a file
      // beside Claude Code's own says it is there.
      const opened = `"$CLAUDE_CONFIG_DIR"/opened`;
      const made = Effect.gen(function* () {
        if (state.opened || (yield* exists)) return true;
        const found = yield* run(`test -e ${opened}`);
        state.opened = found.exitCode === 0;
        return state.opened;
      });
      const open = Effect.gen(function* () {
        const { id } = yield* yield* identity;
        if (!(yield* made)) {
          yield* run(`mkdir -p "$CLAUDE_CONFIG_DIR" && touch ${opened}`);
          state.opened = true;
        }
        return id;
      });

      /**
       * Put the host's tools where Claude Code starts them from. Each turn
       * asks in a directory of its own: a wait left over from the turn
       * before, still running in the sandbox, never takes this turn's calls.
       */
      const offered = (turn: string) =>
        [
          `rm -rf ${HOST_DIR}/req-* ${HOST_DIR}/res`,
          `mkdir -p ${HOST_DIR}/req-${turn} ${HOST_DIR}/res`,
          `printf %s ${turn} > ${HOST_DIR}/turn`,
          writing(`${HOST_DIR}/server.mjs`, HOST_SERVER),
          writing(
            `${HOST_DIR}/tools.json`,
            JSON.stringify(
              tools.definitions.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
              })),
            ),
          ),
          `printf '{"mcpServers":{"${HOST}":{"command":"node","args":["%s/server.mjs"]}}}' ${HOST_DIR} > ${HOST_DIR}/mcp.json`,
        ].join("\n");

      /** Wait in the sandbox for the turn's calls of the host's tools, and take them. */
      const taken = (turn: string) =>
        [
          "i=0",
          "while [ $i -lt 150 ]; do",
          // The turn is over once another began.
          `  [ -d ${HOST_DIR}/req-${turn} ] || break`,
          "  found=0",
          `  for f in ${HOST_DIR}/req-${turn}/*.json; do`,
          `    [ -e "$f" ] || continue`,
          `    cat "$f"; echo; rm -f "$f"; found=1`,
          "  done",
          "  [ $found = 1 ] && break",
          "  sleep 0.1; i=$((i+1))",
          "done",
        ].join("\n");

      /** Run one call here, and write what it gave where the sandbox's server waits. */
      const answer = Effect.fn(function* (
        conversationId: string,
        call: { readonly id: string; readonly name: string; readonly input: unknown },
      ) {
        if (!/^[0-9]+-[0-9]+$/.test(call.id)) return;
        const services = Context.make(ToolCall, { conversationId, callId: call.id }).pipe(
          Context.add(Sandbox, toolSandbox),
          Context.add(ThreadStateStore, threadStateStoreOf(values, conversationId)),
        );
        const result = yield* tools.call(call.name, call.input, services);
        yield* run(
          writing(
            `${HOST_DIR}/res/${call.id}.json`,
            JSON.stringify({ text: result.text, isError: result.isError }),
          ),
        );
      });

      /** Answer the host's tools for as long as a turn runs. */
      const serving = (conversationId: string, turn: string) =>
        run(taken(turn), 60_000).pipe(
          Effect.flatMap((polled) =>
            Effect.forEach(
              polled.stdout.split("\n").filter((line) => line.trim() !== ""),
              (line) =>
                Effect.try({
                  try: () => JSON.parse(line) as { id: string; name: string; input: unknown },
                  catch: (cause) => new HarnessError({ message: messageOf(cause), cause }),
                }).pipe(
                  Effect.flatMap((call) => answer(conversationId, call)),
                  Effect.ignore,
                  Effect.forkScoped,
                ),
            ),
          ),
          // The sandbox did not answer: ask again, a turn may still be running.
          Effect.catch(() => Effect.sleep("1 second")),
          Effect.forever,
        );

      /** One turn: Claude Code runs to its answer, headless. */
      const turn = Effect.fn(function* (text: string, model: AnyModel | undefined) {
        const { id } = yield* yield* identity;
        const started = yield* exists;
        const modelId = models.get((model ?? session.model).modelName);
        const hosted = tools.definitions.length > 0;
        const args = [
          command,
          "--print",
          "--output-format",
          "json",
          // The sandbox is the boundary: nothing in it asks a person.
          "--dangerously-skip-permissions",
          ...(started ? ["--resume", id] : ["--session-id", id]),
          ...(modelId === undefined ? [] : ["--model", modelId]),
          "--append-system-prompt",
          tools.programs === undefined
            ? session.instructions
            : [session.instructions, tools.programs].join("\n\n"),
          ...(allowed.length === 0 ? [] : ["--allowedTools", allowed.join(",")]),
        ];
        const asking = `${(yield* Clock.currentTimeMillis).toString(36)}${turns++}`;
        const pid = `"$CLAUDE_CONFIG_DIR/turn-${asking}.pid"`;
        const line = [
          // Claude Code takes the place of a shell that wrote its process id
          // down, so a turn can be stopped with nothing but a shell.
          `mkdir -p "$CLAUDE_CONFIG_DIR"\nsh -c 'echo $$ > "$0"; exec "$@"' ${pid}`,
          args.map(shellQuote).join(" "),
          // The host's tools are the only MCP server Claude Code is given.
          ...(hosted ? [`--mcp-config ${HOST_DIR}/mcp.json --strict-mcp-config`] : []),
          // A tool list takes every word after it: the prompt is set apart.
          `-- ${shellQuote(text)} </dev/null\ncode=$?; rm -f ${pid}; exit $code`,
        ].join(" ");
        // Stopped, Claude Code ends with an error or with no result at all, or
        // the command that ran it is killed with it.
        const stopped = new EngineTurnCancelled({
          message: "The turn was interrupted.",
        });
        if (state.interrupted) return yield* stopped;
        state.pid = pid;
        const working = run(hosted ? `${offered(asking)}\n${line}` : line, 30 * 60_000).pipe(
          Effect.mapError((error) => (state.interrupted ? stopped : error)),
        );
        // Claude Code calls the model itself: the model's middleware runs
        // around the run the host starts.
        const result = yield* (
          hosted ? working.pipe(Effect.raceFirst(serving(id, asking)), Effect.scoped) : working
        ).pipe(throughModel(guards.get((model ?? session.model).modelName), values, id));
        state.started = true;
        const answer = yield* Effect.try({
          try: () =>
            JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "") as {
              readonly result?: string;
              readonly is_error?: boolean;
              /** `success`, or which error ended the turn. */
              readonly subtype?: string;
              /** What went wrong, where there is no `result`. */
              readonly errors?: ReadonlyArray<string>;
              /** How the model ended its last answer. */
              readonly stop_reason?: string | null;
            },
          catch: () =>
            state.interrupted
              ? stopped
              : new HarnessError({
                  message: `Claude Code exited ${result.exitCode}: ${(result.stderr || result.stdout).slice(-2000)}`,
                }),
        });
        if (answer.is_error === true || answer.subtype?.startsWith("error") === true) {
          if (state.interrupted) return yield* stopped;
          const message = `Claude Code: ${answer.result ?? answer.errors?.join("\n") ?? answer.subtype ?? "failed"}`;
          return yield* answer.subtype === "error_max_turns"
            ? new EngineMaxTurnRequests({ message })
            : new EngineTurnFailed({ message });
        }
        return {
          text: answer.result ?? "",
          stopReason:
            answer.stop_reason === "max_tokens" || answer.stop_reason === "refusal"
              ? answer.stop_reason
              : "end_turn",
        } satisfies Reply;
      });

      /** Work through what is queued, one message at a time. */
      const drain: Effect.Effect<void, never, RuntimeContext> = Effect.gen(function* () {
        while (state.queue.length > 0) {
          const next = state.queue.shift()!;
          state.working = true;
          state.interrupted = false;
          state.pid = undefined;
          yield* Deferred.completeWith(next.done, yield* Effect.exit(turn(next.text, next.model)));
        }
        state.working = false;
        state.worker = undefined;
      }).pipe(Effect.ensuring(Effect.sync(() => void (state.working = false))));

      const submit = Effect.fn(function* (
        text: string,
        sent: { readonly requestId?: string; readonly model?: AnyModel } | undefined,
      ) {
        const known =
          sent?.requestId === undefined ? undefined : state.requests.get(sent.requestId);
        if (known !== undefined) return known;
        const done = yield* Deferred.make<Reply, EngineTurnError | HarnessError>();
        if (sent?.requestId !== undefined) state.requests.set(sent.requestId, done);
        state.queue.push({
          id: sent?.requestId ?? `queued-${sequence++}`,
          text,
          model: sent?.model,
          done,
        });
        if (state.worker === undefined) {
          state.worker = yield* drain.pipe(
            Effect.provideContext(yield* base),
            Effect.forkIn(scope),
          );
        }
        return done;
      });

      const queued = (): ReadonlyArray<QueuedMessage> =>
        state.queue.map((each) => ({ id: each.id, text: each.text, delivery: "queue" as const }));

      const entries = Effect.gen(function* () {
        if (!(yield* exists)) return [] as ReadonlyArray<SessionEntry>;
        const { id } = yield* yield* identity;
        const file = yield* run(`cat ${transcript(id)} 2>/dev/null`);
        const names = new Map<string, string>();
        let seq = 0;
        return file.stdout
          .split("\n")
          .filter((line) => line.trim() !== "")
          .flatMap((line) => itemsOf(line, names))
          .map((item): SessionEntry => ({ seq: ++seq, item }));
      });

      return {
        exists: made,
        open: () => open,
        send: (text, sent) => Effect.asVoid(submit(text, sent)),
        // Headless, Claude Code takes a message when its turn is over.
        steer: (text, sent) => Effect.asVoid(submit(text, sent)),
        withdraw: (id) =>
          Effect.sync(() => {
            const at = state.queue.findIndex((each) => each.id === id);
            if (at >= 0) state.queue.splice(at, 1);
          }),
        prompt: (text, sent) => Effect.flatMap(submit(text, sent), Deferred.await),
        interrupt: Effect.gen(function* () {
          if (!state.working) return;
          state.interrupted = true;
          const { pid } = state;
          // Not in the sandbox yet: the turn stops before it is.
          if (pid === undefined) return;
          // The turn may be on its way into the sandbox, or over by now.
          yield* run(
            [
              `i=0; while [ ! -s ${pid} ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done`,
              `if [ -s ${pid} ]; then kill "$(cat ${pid})" 2>/dev/null || true; fi`,
            ].join("\n"),
          );
        }),
        events: (options) => {
          let emitted = options?.after ?? 0;
          let last: string | undefined;
          const round = Effect.map(entries, (all): ReadonlyArray<SessionEvent> => {
            const waiting = queued();
            const status = state.working || waiting.length > 0 ? "working" : "idle";
            const signature = JSON.stringify([status, waiting]);
            const out: Array<SessionEvent> = [];
            const turned = signature !== last;
            // A stream opens with the status. After that, a session is idle
            // once everything its turn said has been reported.
            const after = turned && last !== undefined && status === "idle";
            if (turned && !after) out.push({ type: "status", status, queued: waiting });
            for (const entry of all) {
              if (entry.seq > emitted) out.push({ type: "item", ...entry });
            }
            if (after) out.push({ type: "status", status, queued: waiting });
            last = signature;
            emitted = Math.max(emitted, all.at(-1)?.seq ?? emitted);
            return out;
          });
          // Claude Code writes its session file as it goes: it is read again while a turn runs.
          return Stream.fromEffect(round).pipe(
            Stream.concat(
              Effect.sleep("2 seconds").pipe(
                Effect.andThen(round),
                Stream.fromEffect,
                Stream.repeat(Schedule.forever),
              ),
            ),
            Stream.flatMap((events) => Stream.fromIterable(events)),
          );
        },
        history: (options) =>
          Effect.map(entries, (all) => {
            const take = options?.take ?? 50;
            const desc = options?.order === "desc";
            const after = options?.after;
            const from = (desc ? all.toReversed() : all).filter((entry) =>
              after === undefined ? true : desc ? entry.seq < after : entry.seq > after,
            );
            const items = from.slice(0, take);
            return { items, ...(from.length > take ? { next: items.at(-1)!.seq } : {}) };
          }),
        delete: Effect.gen(function* () {
          if (state.worker !== undefined) yield* Fiber.interrupt(state.worker);
          const { key } = yield* yield* identity;
          yield* sandboxes.remove(key).pipe(Effect.mapError(failed("Sandbox")));
          states.delete(name);
        }),
      };
    };

    return {
      session,
      values,
      toolName: (tool) =>
        hostTools.isNative(tool) ? hostTools.toolName(tool) : hostName(hostTools.toolName(tool)),
    } satisfies Engine;
  });

/**
 * Run processes on Claude Code: the unmodified CLI, headless, in each
 * session's sandbox. A session is one Claude Code session in a sandbox of
 * its own. Its transcript is Claude Code's own session file, kept in the
 * sandbox's working directory, so it lasts as long as the sandbox keeps
 * that.
 *
 * The sandbox's image needs Claude Code installed
 * (`npm install -g @anthropic-ai/claude-code`). By default it reaches
 * Claude through Amazon Bedrock as the role the sandbox runs as, so there
 * is no key in the sandbox: give that role `bedrock:InvokeModel`, and name
 * each model with `AIAWS.Model`. Set `env` to reach a model another way.
 *
 * What a process mentions runs in one of two places. A coding tool
 * (`ClaudeCode.CodingTools`) is Claude Code's own, in the sandbox. A tool
 * of yours, an MCP server's tools and code mode programs run in your
 * program, with its bindings. Claude Code finds them as one MCP server in
 * the sandbox, which holds nothing: it writes each call to a file, and the
 * host takes it over the connection it already has to the sandbox. Nothing
 * in the sandbox can reach your program, and no credential of yours is
 * there. That server needs `node`, which Claude Code needs too.
 *
 * With `AI.LocalSandboxes` the sandbox is the machine your program runs
 * on, an AgentCore Runtime session's microVM: Claude Code is a process
 * beside the program, and both run as the runtime's role.
 *
 * Messages are worked through one at a time, and which are waiting is
 * remembered for the life of the host.
 *
 * **Example:** Claude Code beside the program, on an AgentCore Runtime
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart } from "./Models.ts";
 *
 * // Provided to a program an `AWS.BedrockAgentCore.Runtime` hosts, whose
 * // image has Claude Code: each session's microVM runs both.
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(ClaudeCode.Harness(), ClaudeCode.CodingTools, AI.DefaultModel(Smart)).pipe(
 *       Layer.provideMerge(
 *         Layer.mergeAll(
 *           AI.LocalSandboxes({ directory: "/mnt/workspace" }),
 *           AIAWS.Model(Smart, { model: "us.anthropic.claude-sonnet-5-5" }),
 *         ),
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 */
export const Harness = (options: HarnessOptions = {}): Layer.Layer<AiHarness, never, Sandboxes> =>
  makeHarness<Sandboxes>(ENGINE, (engineOptions) => engine(engineOptions, options));
