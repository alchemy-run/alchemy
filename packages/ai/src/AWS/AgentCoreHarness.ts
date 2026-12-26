/**
 * `AI.Harness` on an Amazon Bedrock AgentCore harness.
 *
 * @module
 */
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import { CurrentCaller } from "alchemy/CapabilityGraph";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { sha256 } from "alchemy/Util/sha256";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as CodingToolTags from "../CodingTools.ts";
import {
  EngineTurnFailed,
  grantsOf,
  HarnessError,
  makeHarness,
  type Engine,
  type EngineOptions,
  type EngineSession,
  type EngineValues,
  type Harness,
  type Reply,
  type SessionEvent,
} from "../Harness.ts";
import { messageOf, resolveHostTools } from "../internal/HostTools.ts";
import { throughModel } from "../internal/turn.ts";
import type { AnyModel, ModelService } from "../Model.ts";
import { granting, Sandbox, Sandboxes, sandboxOf } from "../Sandbox.ts";
import type { QueuedMessage, SessionEntry, SessionItem } from "../Session.ts";
import { ThreadStateStore, threadStateStoreOf } from "../ThreadState.ts";
import { ToolCall, type ToolTagClass } from "../Tool.ts";
import { type RuntimeCommand, runtimeSessionSandbox } from "./internal/RuntimeSession.ts";
import { HarnessStorage } from "./Storage.ts";

/** The name this harness's own tools are provided under. */
const ENGINE = "agentcore";

/** How many rounds of the host's tools one turn may take. */
const MAX_STEPS = 64;

/** Where a command starts when it names no directory: where the service starts it. */
const HOME = ".";

const native = <Self>(tag: ToolTagClass<Self, string>, tool: string): Layer.Layer<Self> =>
  tag.native(ENGINE, tool);

/**
 * A Layer for the coding tools an AgentCore harness has: its own `shell`,
 * `read`, `edit` and `write`, which run in the session's microVM. It has no
 * search tools of its own: the model searches with `shell`.
 *
 * @layer
 * @provides AI.Bash, AI.Read, AI.Edit, AI.Write
 */
export const AgentCoreCodingTools = Layer.mergeAll(
  native(CodingToolTags.Bash, "shell"),
  native(CodingToolTags.Read, "read"),
  native(CodingToolTags.Edit, "edit"),
  native(CodingToolTags.Write, "write"),
);

type Invoke = Effect.Success<ReturnType<AgentCore.InvokeHarness["Service"]>>;
type Message = AgentCore.InvokeHarnessRequest["messages"][number];

const plain = (text: unknown): string =>
  Redacted.isRedacted(text) ? String(Redacted.value(text)) : typeof text === "string" ? text : "";

/** One block of a message, as the stream builds it. */
interface Block {
  kind: "text" | "call" | "result";
  id: string;
  name: string;
  text: string;
  isError: boolean;
}

/** One message of a turn, read off the stream. */
interface Said {
  readonly role: string;
  readonly blocks: ReadonlyArray<Block>;
  readonly stop: string | undefined;
}

/** The answer of a turn whose last message stopped for `stop`, or how the turn failed. */
const ended = (text: string, stop: string | undefined): Effect.Effect<Reply, EngineTurnFailed> => {
  const failure = (stopReason: EngineTurnFailed["stopReason"], message: string) =>
    Effect.fail(new EngineTurnFailed({ stopReason, message: `AgentCore harness: ${message}` }));
  switch (stop) {
    case undefined:
      return failure("error", "the turn ended without an answer");
    case "malformed_model_output":
    case "malformed_tool_use":
    case "timeout_exceeded":
      return failure("error", `the turn ended with ${stop}`);
    case "max_iterations_exceeded":
      return failure("max_turn_requests", "the turn ran out of iterations");
    case "interrupted":
      return failure("cancelled", "the turn was interrupted");
    case "max_tokens":
    case "max_output_tokens_exceeded":
    case "model_context_window_exceeded":
      return Effect.succeed({ text, stopReason: "max_tokens" });
    case "content_filtered":
      return Effect.succeed({ text, stopReason: "refusal" });
    default:
      return Effect.succeed({ text, stopReason: "end_turn" });
  }
};

const parsed = (json: string): unknown => {
  if (json.trim() === "") return {};
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
};

/** The transcript items of one message. */
const itemsOf = (said: Said, names: Map<string, string>): ReadonlyArray<SessionItem> => {
  const items: Array<SessionItem> = [];
  const text = said.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("");
  const calls = said.blocks.filter((block) => block.kind === "call");
  for (const call of calls) names.set(call.id, call.name);
  if (said.role === "assistant" && (text !== "" || calls.length > 0)) {
    items.push({
      type: "assistant",
      text,
      toolCalls: calls.map((call) => ({ id: call.id, name: call.name, input: parsed(call.text) })),
    });
  }
  for (const block of said.blocks) {
    if (block.kind !== "result") continue;
    items.push({
      type: "tool",
      callId: block.id,
      name: names.get(block.id) ?? "",
      output: block.text,
      isError: block.isError,
    });
  }
  return items;
};

interface Pending {
  readonly id: string;
  readonly text: string;
  readonly model: AnyModel | undefined;
  readonly done: Deferred.Deferred<Reply, EngineTurnFailed | HarnessError>;
}

const engine = (invoke: Invoke, command: RuntimeCommand, options: EngineOptions) =>
  Effect.gen(function* () {
    const captured = yield* Effect.context<never>();
    // Where each session's messages are worked through, and where MCP
    // clients live: they outlive the call that sent a message.
    const scope = yield* Scope.make();
    const given = Option.getOrUndefined(yield* Effect.serviceOption(HarnessStorage));

    // Without storage, what a session said is kept for the life of the host.
    const memory = new Map<string, string>();
    const storage: HarnessStorage["Service"] = given ?? {
      get: (key) => Effect.sync(() => memory.get(key)),
      create: (key, value) =>
        Effect.sync(() => (memory.has(key) ? false : (memory.set(key, value), true))),
      put: (key, value) => Effect.sync(() => void memory.set(key, value)),
      delete: (key) => Effect.sync(() => void memory.delete(key)),
    };

    const models = new Map<string, string>();
    // Each model as it was provided, with the middleware it lists.
    const guards = new Map<string, ModelService>();
    for (const model of options.models as ReadonlyArray<AnyModel>) {
      const service = yield* Effect.service(model as Context.Key<unknown, ModelService>);
      guards.set(model.modelName, service);
      if (service.options.id === undefined) {
        return yield* Effect.die(
          new HarnessError({
            message: `The model ${model.modelName} is not one Bedrock hosts. An AgentCore harness calls the model itself: provide it with AIAWS.Model.`,
          }),
        );
      }
      models.set(model.modelName, service.options.id);
    }

    const hostTools = yield* resolveHostTools({
      engine: ENGINE,
      harness: "AIAWS.AgentCoreHarness",
      codingTools: "AIAWS.AgentCoreCodingTools",
      where: "in the session's microVM",
      tools: options.tools,
      scope,
    });

    const base = Effect.map(Effect.context<RuntimeContext>(), (call) =>
      Context.merge(captured, call).pipe(Context.omit(Scope.Scope)),
    );

    const failed = (cause: unknown) =>
      new HarnessError({ message: `AgentCore harness: ${messageOf(cause)}`, cause });

    /**
     * The session's microVM as a tool's `AI.Sandbox`: the one the harness's
     * own shell works in. It is the harness's to give, as every harness's
     * sandbox is, so a tool that asks for it is not held to having bound it.
     */
    const services = (name: string, conversationId: string, callId: string) => {
      const box = granting(
        sandboxOf(runtimeSessionSandbox(command, conversationId, HOME)),
        grantsOf(options.grants, name),
      );
      const own = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.provideService(effect, CurrentCaller, undefined);
      return Context.make(ToolCall, { conversationId, callId }).pipe(
        Context.add(Sandbox, {
          exec: (line, options) => own(box.exec(line, options)),
          readFile: (path) => own(box.readFile(path)),
          readTextFile: (path) => own(box.readTextFile(path)),
          writeFile: (path, content) => own(box.writeFile(path, content)),
        }),
        Context.add(ThreadStateStore, threadStateStoreOf(values, conversationId)),
      );
    };

    interface State {
      readonly queue: Array<Pending>;
      working: boolean;
      worker: Fiber.Fiber<void> | undefined;
      current: Fiber.Fiber<unknown, unknown> | undefined;
      readonly requests: Map<string, Pending["done"]>;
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
          worker: undefined,
          current: undefined,
          requests: new Map(),
        };
        states.set(name, state);
      }
      return state;
    };

    const session = (name: string, session: Parameters<Engine["session"]>[1]): EngineSession => {
      const state = stateOf(name);
      const tools = hostTools.forSession(session.tools);
      const own = new Set(tools.definitions.map((tool) => tool.name));
      const instructions =
        tools.programs === undefined
          ? session.instructions
          : [session.instructions, tools.programs].join("\n\n");

      // A deleted session's name starts empty: the service keeps a
      // conversation for as long as its id lives, so each life of a name
      // has an id of its own.
      const lifeKey = `agentcore/${name}/life`;
      const life = Effect.map(storage.get(lifeKey), (value) => Number(value ?? "0"));
      const prefix = Effect.map(life, (n) => `agentcore/${name}/${n}`);
      const sessionId = Effect.flatMap(life, (n) =>
        Effect.map(sha256(`${name}#${n}`), (hex) => `alchemy-${hex.slice(0, 48)}`),
      );

      /** The transcript: one stored value for each message the stream gave. */
      const count = Effect.flatMap(prefix, (at) =>
        Effect.map(storage.get(`${at}/count`), (value) =>
          value === undefined ? undefined : Number(value),
        ),
      );
      const entries = Effect.gen(function* () {
        const at = yield* prefix;
        const stored = (yield* count) ?? 0;
        const chunks = yield* Effect.forEach(
          Array.from({ length: stored }, (_, index) => index),
          (index) => storage.get(`${at}/${index}`),
          { concurrency: 8 },
        );
        let seq = 0;
        return chunks
          .flatMap((chunk) =>
            chunk === undefined ? [] : (JSON.parse(chunk) as ReadonlyArray<SessionItem>),
          )
          .map((item): SessionEntry => ({ seq: ++seq, item }));
      });
      const append = Effect.fn(function* (items: ReadonlyArray<SessionItem>) {
        if (items.length === 0) return;
        const at = yield* prefix;
        const stored = (yield* count) ?? 0;
        yield* storage.put(`${at}/${stored}`, JSON.stringify(items));
        yield* storage.put(`${at}/count`, String(stored + 1));
      });

      /** One request of the harness, read to its end. */
      const ask = Effect.fn(function* (
        id: string,
        messages: ReadonlyArray<Message>,
        model: string | undefined,
      ) {
        const response = yield* invoke({
          runtimeSessionId: id,
          messages: [...messages],
          ...(model === undefined ? {} : { model: { bedrockModelConfig: { modelId: model } } }),
          systemPrompt: [{ text: Redacted.make(instructions) }],
          tools: tools.definitions.map((tool) => ({
            type: "inline_function",
            name: tool.name,
            config: {
              inlineFunction: {
                description: Redacted.make(tool.description),
                inputSchema: tool.inputSchema,
              },
            },
          })),
          // Named tools replace the harness's own set for this request.
          allowedTools: [...tools.natives, ...tools.definitions.map((tool) => `@${tool.name}`)],
        }).pipe(Effect.mapError(failed));

        const said: Array<Said> = [];
        let role = "assistant";
        let blocks = new Map<number, Block>();
        const names = new Map<string, string>();
        yield* response.stream.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              const refused =
                event.runtimeClientError ??
                event.validationException ??
                event.internalServerException;
              if (refused !== undefined) {
                return yield* new EngineTurnFailed({
                  stopReason: "error",
                  message: `AgentCore harness: ${plain(refused.message)}`,
                });
              }
              if (event.messageStart !== undefined) {
                role = event.messageStart.role;
                blocks = new Map();
              }
              const start = event.contentBlockStart;
              if (start?.start.toolUse !== undefined) {
                blocks.set(start.contentBlockIndex, {
                  kind: "call",
                  id: start.start.toolUse.toolUseId,
                  name: start.start.toolUse.name,
                  text: "",
                  isError: false,
                });
              } else if (start?.start.toolResult !== undefined) {
                blocks.set(start.contentBlockIndex, {
                  kind: "result",
                  id: start.start.toolResult.toolUseId,
                  name: "",
                  text: "",
                  isError: start.start.toolResult.status === "error",
                });
              }
              const delta = event.contentBlockDelta;
              if (delta !== undefined) {
                let block = blocks.get(delta.contentBlockIndex);
                if (block === undefined) {
                  block = { kind: "text", id: "", name: "", text: "", isError: false };
                  blocks.set(delta.contentBlockIndex, block);
                }
                if (delta.delta.text !== undefined) block.text += plain(delta.delta.text);
                if (delta.delta.toolUse !== undefined)
                  block.text += plain(delta.delta.toolUse.input);
                for (const part of delta.delta.toolResult ?? []) {
                  block.text +=
                    part.text !== undefined ? plain(part.text) : JSON.stringify(part.json);
                }
              }
              if (event.messageStop !== undefined) {
                const message: Said = {
                  role,
                  blocks: [...blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block),
                  stop: event.messageStop.stopReason,
                };
                said.push(message);
                blocks = new Map();
                // Stored as it is said, so a reader follows the turn.
                yield* append(itemsOf(message, names));
              }
            }),
          ),
          Effect.mapError((cause) => ("_tag" in cause ? cause : failed(cause))),
        );
        return said;
      });

      /** One turn: the harness runs to its answer, stopping for the host's tools. */
      const turn = Effect.fn(function* (text: string, model: AnyModel | undefined) {
        const id = yield* sessionId;
        const modelId = models.get((model ?? session.model).modelName);
        yield* append([{ type: "user", text }]);
        let messages: ReadonlyArray<Message> = [
          { role: "user", content: [{ text: Redacted.make(text) }] },
        ];
        let answer = "";
        // A turn stops for the host as often as the model calls its tools.
        for (let step = 0; step < MAX_STEPS; step++) {
          // The harness calls the model itself: the model's middleware
          // runs around each request the host makes of it.
          const said = yield* ask(id, messages, modelId).pipe(
            throughModel(guards.get((model ?? session.model).modelName), values, id),
          );
          const last = said.findLast((message) => message.role === "assistant");
          const spoken = (last?.blocks ?? [])
            .filter((block) => block.kind === "text")
            .map((block) => block.text)
            .join("");
          if (spoken !== "") answer = spoken;
          const calls =
            said.at(-1)?.stop === "tool_use"
              ? (last?.blocks ?? []).filter((block) => block.kind === "call" && own.has(block.name))
              : [];
          if (calls.length === 0) return yield* ended(answer, said.at(-1)?.stop);
          const results = yield* Effect.forEach(
            calls,
            (call) =>
              Effect.map(
                tools.call(call.name, parsed(call.text), services(name, id, call.id)),
                (result) => ({
                  call,
                  result,
                }),
              ),
            { concurrency: 4 },
          );
          yield* append(
            results.map(({ call, result }) => ({
              type: "tool" as const,
              callId: call.id,
              name: call.name,
              output: result.text,
              isError: result.isError,
            })),
          );
          // Every call of one answer is given its result in one message.
          messages = [
            {
              role: "user",
              content: results.map(({ call, result }) => ({
                toolResult: {
                  toolUseId: call.id,
                  content: [{ text: Redacted.make(result.text) }],
                  status: result.isError ? "error" : "success",
                },
              })),
            },
          ];
        }
        return yield* new EngineTurnFailed({
          stopReason: "max_turn_requests",
          message: `AgentCore harness: the turn called the host's tools ${MAX_STEPS} times without an answer`,
        });
      });

      /** Work through what is queued, one message at a time. */
      const drain: Effect.Effect<void, never, RuntimeContext> = Effect.gen(function* () {
        while (state.queue.length > 0) {
          const next = state.queue.shift()!;
          state.working = true;
          const running = yield* Effect.forkChild(turn(next.text, next.model));
          state.current = running;
          const exit = yield* Fiber.await(running);
          state.current = undefined;
          yield* Deferred.completeWith(
            next.done,
            exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)
              ? Effect.fail(
                  new EngineTurnFailed({
                    stopReason: "cancelled",
                    message: "The turn was interrupted.",
                  }),
                )
              : exit,
          );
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
        const done = yield* Deferred.make<Reply, EngineTurnFailed | HarnessError>();
        if (sent?.requestId !== undefined) {
          state.requests.set(sent.requestId, done);
          // Another host, or this one before it restarted, already ran it.
          const first = yield* storage.create(`agentcore/${name}/request/${sent.requestId}`, "1");
          if (!first) {
            yield* Deferred.succeed(done, { text: "", stopReason: "end_turn" } as const);
            return done;
          }
        }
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

      return {
        exists: Effect.map(count, (stored) => stored !== undefined),
        // A session is what the host has stored of it: an empty transcript
        // is a session nothing has been said in.
        open: () =>
          Effect.gen(function* () {
            if ((yield* count) === undefined) yield* storage.put(`${yield* prefix}/count`, "0");
            return yield* sessionId;
          }),
        send: (text, sent) => Effect.asVoid(submit(text, sent)),
        // A request of the harness runs to its end: a message waits for it.
        steer: (text, sent) => Effect.asVoid(submit(text, sent)),
        withdraw: (id) =>
          Effect.sync(() => {
            const at = state.queue.findIndex((each) => each.id === id);
            if (at >= 0) state.queue.splice(at, 1);
          }),
        prompt: (text, sent) => Effect.flatMap(submit(text, sent), Deferred.await),
        // Closing the request's stream is how a request of the harness is stopped.
        interrupt: Effect.suspend(() =>
          state.current === undefined ? Effect.void : Fiber.interrupt(state.current),
        ),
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
          // The transcript is stored as the turn runs, by whichever host runs it.
          return Stream.fromEffect(round).pipe(
            Stream.concat(
              Effect.sleep("1 second").pipe(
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
          const at = yield* prefix;
          const stored = yield* count;
          if (stored !== undefined) {
            yield* Effect.forEach(
              Array.from({ length: stored }, (_, index) => index),
              (index) => storage.delete(`${at}/${index}`),
              { concurrency: 8, discard: true },
            );
            yield* storage.delete(`${at}/count`);
            yield* storage.put(lifeKey, String((yield* life) + 1));
          }
          states.delete(name);
        }),
      };
    };

    const values: EngineValues = {
      get: (key) => storage.get(`value/${key}`),
      put: (key, value) => storage.put(`value/${key}`, value),
      delete: (key) => storage.delete(`value/${key}`),
    };

    return { session, values, toolName: hostTools.toolName } satisfies Engine;
  });

/** Options of {@link AgentCoreHarness}. */
export interface AgentCoreHarnessOptions<E, R> {
  /**
   * The agent this Layer drives: an `AWS.BedrockAgentCore.Harness`, which
   * is AWS's name for an agent declared as configuration (its model,
   * prompt and tools), whose loop AWS runs.
   */
  readonly agent: Effect.Effect<AgentCore.Harness, E, R>;
}

/**
 * Run processes on an Amazon Bedrock AgentCore harness: AWS runs the agent
 * loop, in a microVM for each session. Declare one
 * `AWS.BedrockAgentCore.Harness` and pass it as `agent`, and every process
 * of this place runs on it, each with its own prose, model and tools.
 *
 * Two things are called a harness here. `AWS.BedrockAgentCore.Harness` is
 * AWS's resource: the agent, as configuration. This Layer is an
 * `AI.Harness`: what drives that agent for your processes.
 *
 * What a process mentions runs in one of two places. A coding tool
 * (`AIAWS.AgentCoreCodingTools`) is the harness's own, in the session's
 * microVM. A tool of yours, an MCP server's tools and code mode programs
 * run in your program, with its bindings: the harness stops and hands each
 * call to this host, so no credential of yours enters the microVM. A
 * tool's `AI.Sandbox` is that session's microVM.
 *
 * The harness keeps each session's conversation, and this Layer keeps its
 * transcript: in memory, or in a table with `AIAWS.TableStorage` wherever a
 * host can restart. Messages are worked through one at a time. The host is
 * granted `bedrock-agentcore:InvokeHarness` and
 * `bedrock-agentcore:InvokeAgentRuntimeCommand` on the harness, and
 * nothing else.
 *
 * **Example:** Processes on an AgentCore harness
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart, SmartLive } from "./Models.ts";
 *
 * const Agent = AWS.BedrockAgentCore.Harness("Agent", {
 *   executionRoleArn: role.roleArn,
 *   model: { bedrockModelConfig: { modelId: "us.anthropic.claude-sonnet-5-5" } },
 * });
 *
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(
 *     Layer.mergeAll(AIAWS.AgentCoreCodingTools, AI.DefaultModel(Smart)).pipe(
 *       Layer.provideMerge(Layer.mergeAll(AIAWS.AgentCoreHarness({ agent: Agent }), SmartLive)),
 *     ),
 *   ),
 * );
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const AgentCoreHarness = <E, R>({
  agent: harness,
}: AgentCoreHarnessOptions<E, R>): Layer.Layer<Harness | Sandboxes, E, R> =>
  Layer.mergeAll(
    Layer.unwrap(
      Effect.gen(function* () {
        const agent = yield* harness;
        const invoke = yield* AgentCore.InvokeHarness(agent);
        const command = yield* AgentCore.InvokeAgentRuntimeCommand(agent);
        return makeHarness<never>(ENGINE, (options) => engine(invoke, command, options));
      }),
    ),
    // A session's sandbox is its microVM: the key is the session's id at
    // the harness, and its life is the session's. A tool that uses
    // `AI.Sandbox` reaches the harness through this Layer.
    Layer.effect(
      Sandboxes,
      Effect.gen(function* () {
        const command = yield* AgentCore.InvokeAgentRuntimeCommand(yield* harness);
        return {
          open: (key) => Effect.succeed(runtimeSessionSandbox(command, key, HOME)),
          suspend: () => Effect.void,
          remove: () => Effect.void,
        };
      }),
    ),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(AgentCore.InvokeHarnessHttp, AgentCore.InvokeAgentRuntimeCommandHttp),
    ),
  ) as Layer.Layer<Harness | Sandboxes, E, R>;
