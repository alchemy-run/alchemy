/**
 * `AI.Harness` on Claude Code, run headless in each session's sandbox.
 *
 * @module
 */
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { isCodeMode } from "../CodeMode.ts";
import * as CodingToolTags from "../CodingTools.ts";
import {
  grantsOf,
  HarnessError,
  makeHarness,
  memoryValues,
  type Engine,
  type EngineOptions,
  type EngineSession,
  type Harness as AiHarness,
  type SessionEvent,
} from "../Harness.ts";
import { isMcpServer } from "../McpServer.ts";
import type { AnyModel, ModelService } from "../Model.ts";
import { granting, Sandboxes, sandboxOf, type Sandbox } from "../Sandbox.ts";
import type { QueuedMessage, SessionEntry, SessionItem } from "../Session.ts";
import { isToolGroup, isToolTag, type ToolTagClass, type ToolTagService } from "../Tool.ts";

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
   * @default { CLAUDE_CODE_USE_BEDROCK: "1" }: Amazon Bedrock, as the role the sandbox runs as
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * The command that runs Claude Code in the sandbox.
   * @default "claude"
   */
  readonly command?: string;
}

const flatten = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.flatMap((tool) => (isToolGroup(tool) ? flatten(tool.tools) : [tool]));

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

const sha256 = (text: string) =>
  Effect.promise(async () => {
    const hash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    );
    return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  });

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
      if (block.type === "text") return [{ type: "user", text: String(block.text ?? "") }];
      if (block.type !== "tool_result") return [];
      const callId = String(block.tool_use_id ?? "");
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
  readonly done: Deferred.Deferred<string, HarnessError>;
}

const engine = (options: EngineOptions, harness: HarnessOptions) =>
  Effect.gen(function* () {
    const sandboxes = yield* Sandboxes;
    const captured = yield* Effect.context<never>();
    // Where each session's messages are worked through: it outlives the call that sent one.
    const scope = yield* Scope.make();
    const command = harness.command ?? "claude";
    const env = harness.env ?? { CLAUDE_CODE_USE_BEDROCK: "1" };

    const models = new Map<string, string>();
    for (const model of options.models as ReadonlyArray<AnyModel>) {
      const service = yield* Effect.service(model as Context.Key<unknown, ModelService>);
      if (service.options.id === undefined) {
        return yield* Effect.die(
          new HarnessError({
            message: `The model ${model.modelName} has no id for Claude Code to ask for. Claude Code calls the model itself: provide it with AIAWS.Model.`,
          }),
        );
      }
      models.set(model.modelName, service.options.id);
    }

    const natives = new Map<string, string>();
    for (const tool of flatten(options.tools)) {
      const unsupported = (what: string) =>
        Effect.die(
          new HarnessError({
            message: `ClaudeCode.Harness does not run ${what} yet: Claude Code works in the sandbox, where your program's tools are not. Give it its coding tools (ClaudeCode.CodingTools).`,
          }),
        );
      if (isMcpServer(tool)) return yield* unsupported("MCP servers");
      if (isCodeMode(tool)) return yield* unsupported("code mode");
      if (!isToolTag(tool)) return yield* unsupported("tools of your own");
      const impl = yield* Effect.service(tool as unknown as Context.Key<unknown, ToolTagService>);
      if (impl.kind !== "native" || impl.engine !== ENGINE) {
        return yield* unsupported(`AI.Tool/${tool.toolName} as given`);
      }
      natives.set(tool.key, String(impl.tool));
    }

    const base = Effect.map(Effect.context<RuntimeContext>(), (call) =>
      Context.merge(captured, call).pipe(Context.omit(Scope.Scope)),
    );

    interface State {
      readonly queue: Array<Pending>;
      working: boolean;
      worker: Fiber.Fiber<void> | undefined;
      readonly requests: Map<string, Deferred.Deferred<string, HarnessError>>;
      started: boolean | undefined;
    }
    const states = new Map<string, State>();
    const stateOf = (name: string): State => {
      let state = states.get(name);
      if (state === undefined) {
        state = {
          queue: [],
          working: false,
          worker: undefined,
          requests: new Map(),
          started: undefined,
        };
        states.set(name, state);
      }
      return state;
    };

    const session = (name: string, session: Parameters<Engine["session"]>[1]): EngineSession => {
      const state = stateOf(name);
      const allowed = flatten(session.tools).flatMap((tool) => {
        const found = isToolTag(tool) ? natives.get(tool.key) : undefined;
        return found === undefined ? [] : [found];
      });

      const identity = Effect.cached(
        Effect.map(sha256(name), (hex) => ({ id: uuidOf(hex), key: `cc-${hex.slice(0, 40)}` })),
      );

      /** The session's sandbox, with what its process was granted on every command. */
      const sandbox = Effect.gen(function* () {
        const { key } = yield* yield* identity;
        const handle = yield* sandboxes.open(key).pipe(Effect.mapError(failed("Sandbox")));
        return granting(sandboxOf(handle), grantsOf(options.grants, name)) as Sandbox["Service"];
      });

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

      const exists = Effect.gen(function* () {
        if (state.started !== undefined) return state.started;
        const { id } = yield* yield* identity;
        const found = yield* run(`ls ${transcript(id)} >/dev/null 2>&1`);
        state.started = found.exitCode === 0;
        return state.started;
      });

      /** One turn: Claude Code runs to its answer, headless. */
      const turn = Effect.fn(function* (text: string, model: AnyModel | undefined) {
        const { id } = yield* yield* identity;
        const started = yield* exists;
        const modelId = models.get((model ?? session.model).modelName);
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
          session.instructions,
          ...(allowed.length === 0 ? [] : ["--allowedTools", allowed.join(",")]),
          // A tool list takes every word after it: the prompt is set apart.
          "--",
          text,
        ];
        const result = yield* run(`${args.map(quote).join(" ")} </dev/null`, 30 * 60_000);
        state.started = true;
        const answer = yield* Effect.try({
          try: () =>
            JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "") as {
              readonly result?: string;
              readonly is_error?: boolean;
            },
          catch: () =>
            new HarnessError({
              message: `Claude Code exited ${result.exitCode}: ${(result.stderr || result.stdout).slice(-2000)}`,
            }),
        });
        if (answer.is_error === true) {
          return yield* Effect.fail(
            new HarnessError({ message: `Claude Code: ${answer.result ?? "failed"}` }),
          );
        }
        return answer.result ?? "";
      });

      /** Work through what is queued, one message at a time. */
      const drain: Effect.Effect<void, never, RuntimeContext> = Effect.gen(function* () {
        while (state.queue.length > 0) {
          const next = state.queue.shift()!;
          state.working = true;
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
        const done = yield* Deferred.make<string, HarnessError>();
        if (sent?.requestId !== undefined) state.requests.set(sent.requestId, done);
        state.queue.push({
          id: sent?.requestId ?? `${Date.now()}-${state.queue.length}`,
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
        exists,
        open: () => Effect.map(Effect.flatten(identity), ({ id }) => id),
        send: (text, sent) => Effect.asVoid(submit(text, sent)),
        // Headless, Claude Code takes a message when its turn is over.
        steer: (text, sent) => Effect.asVoid(submit(text, sent)),
        withdraw: (id) =>
          Effect.sync(() => {
            const at = state.queue.findIndex((each) => each.id === id);
            if (at >= 0) state.queue.splice(at, 1);
          }),
        prompt: (text, sent) =>
          Effect.map(Effect.flatMap(submit(text, sent), Deferred.await), (answer) => ({
            text: answer,
          })),
        interrupt: Effect.gen(function* () {
          if (!state.working) return;
          const { id } = yield* yield* identity;
          // Its own process, named by the session it was started for.
          yield* run(`pkill -f ${quote(id)} || true`);
        }),
        events: (options) => {
          let emitted = options?.after ?? 0;
          let last: string | undefined;
          const round = Effect.map(entries, (all): ReadonlyArray<SessionEvent> => {
            const waiting = queued();
            const status = state.working || waiting.length > 0 ? "working" : "idle";
            const signature = JSON.stringify([status, waiting]);
            const out: Array<SessionEvent> = [];
            if (signature !== last) out.push({ type: "status", status, queued: waiting });
            last = signature;
            for (const entry of all) {
              if (entry.seq > emitted) out.push({ type: "item", ...entry });
            }
            emitted = Math.max(emitted, all.at(-1)?.seq ?? emitted);
            return out;
          });
          // Claude Code writes its session file as it goes: it is read again while a turn runs.
          return Stream.fromEffect(round).pipe(
            Stream.concat(
              Stream.fromEffect(Effect.andThen(Effect.sleep("2 seconds"), round)).pipe(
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
      values: memoryValues(),
      toolName: (tool) =>
        (isToolTag(tool) ? natives.get(tool.key) : undefined) ??
        (tool as { toolName?: string }).toolName ??
        "",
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
 * A process on this harness may mention Claude Code's coding tools
 * (`ClaudeCode.CodingTools`) and nothing else: its own tools, MCP servers
 * and code mode run in your program, which Claude Code in the sandbox
 * cannot call yet. Messages are worked through one at a time, and which
 * are waiting is remembered for the life of the host.
 *
 * **Example:** Claude Code in AgentCore sandboxes
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart } from "./Models.ts";
 *
 * const Base = AWS.Bedrock.ToolRunner("Base", {
 *   packages: ["nodejs", "npm", "git"],
 *   setup: ["npm install -g @anthropic-ai/claude-code"],
 *   filesystemConfigurations: [{ sessionStorage: { mountPath: "/mnt/workspace" } }],
 *   policyStatements: [
 *     {
 *       Effect: "Allow",
 *       Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
 *       Resource: ["*"],
 *     },
 *   ],
 * });
 *
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(ClaudeCode.Harness(), ClaudeCode.CodingTools, AI.DefaultModel(Smart)).pipe(
 *       Layer.provideMerge(
 *         Layer.mergeAll(
 *           AIAWS.Sandboxes(Base, { persistent: true }),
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
