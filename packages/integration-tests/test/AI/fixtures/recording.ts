import * as AI from "@alchemy.run/ai";
import { grantsOf, makeHarness, type SessionGrants } from "@alchemy.run/ai/Harness";
import { granting } from "@alchemy.run/ai/Sandbox";
import { threadStateStoreOf } from "@alchemy.run/ai/ThreadState";
import {
  callTool,
  isToolGroup,
  isToolTag,
  type ToolHandler,
  type ToolSpec,
  type ToolTagService,
} from "@alchemy.run/ai/Tool";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** What a recording harness was asked to run. */
interface Recorded {
  readonly instructions: string;
  readonly tools: ReadonlyArray<string>;
  /** The model the session was opened on. */
  model: string;
  readonly messages: Array<{
    readonly text: string;
    readonly requestId?: string;
    readonly model?: string;
    /** Set on a message that was steered. */
    readonly steered?: true;
  }>;
  /** How often the session was interrupted. */
  interrupts: number;
}

/** An `AI.Harness` that runs nothing: it keeps what each session was given. */
export const recording = () => {
  const sessions = new Map<string, Recorded>();
  const tools = new Map<string, { spec: ToolSpec; handler: ToolHandler<ToolSpec> }>();
  const values = new Map<string, string>();
  const opened: Array<{ models: ReadonlyArray<string>; tools: ReadonlyArray<string> }> = [];
  const toolName = (tool: unknown) => (tool as { toolName: string }).toolName;
  /** What each process's sessions give their sandbox, as the harness was opened with it. */
  let grants: ReadonlyArray<SessionGrants> = [];
  const layer = makeHarness<never>("recording", (options) =>
    Effect.map(Effect.context<never>(), (provided) => {
      grants = options.grants;
      opened.push({
        models: options.models.map((model) => model.modelName),
        tools: options.tools.map(toolName),
      });
      // A group stands for its tools, as on a real harness.
      const flat = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
        tools.flatMap((tool) =>
          AI.isCodeMode(tool) || isToolGroup(tool)
            ? flat(tool.tools as ReadonlyArray<unknown>)
            : [tool],
        );
      for (const tool of flat(options.tools)) {
        const { spec, handler } = tool as { spec?: ToolSpec; handler?: ToolHandler<ToolSpec> };
        if (spec !== undefined && handler !== undefined)
          tools.set(toolName(tool), { spec, handler });
        // A tool known only by name: its Layer holds what it is.
        if (isToolTag(tool)) {
          const service = Context.getOption(
            provided,
            tool as never,
          ) as Option.Option<ToolTagService>;
          if (Option.isSome(service) && service.value.kind === "tool") {
            tools.set(toolName(tool), service.value);
          }
        }
      }
      return {
        values: {
          get: (key) => Effect.sync(() => values.get(key)),
          put: (key, value) => Effect.sync(() => void values.set(key, value)),
          delete: (key) => Effect.sync(() => void values.delete(key)),
        },
        toolName: (tool) => `rec_${toolName(tool)}`,
        session: (name, options) => {
          const record = (opened?: AI.AnyModel) => {
            let session = sessions.get(name);
            if (session === undefined) {
              session = {
                instructions: options.instructions,
                tools: options.tools.map(toolName),
                model: (opened ?? options.model).modelName,
                messages: [],
                interrupts: 0,
              };
              sessions.set(name, session);
            }
            return session;
          };
          const submit = (text: string, sent?: AI.SendOptions, steered = false) =>
            Effect.sync(() => {
              const session = record();
              if (sent?.requestId !== undefined) {
                if (session.messages.some((message) => message.requestId === sent.requestId)) {
                  return;
                }
              }
              session.messages.push({
                text,
                ...(sent?.requestId === undefined ? {} : { requestId: sent.requestId }),
                model: sent?.model?.modelName ?? session.model,
                ...(steered ? { steered: true as const } : {}),
              });
            });
          /** Each message is one stored item, numbered from 1. */
          const entries = () =>
            (sessions.get(name)?.messages ?? []).map((message, index): AI.SessionEntry => ({
              seq: index + 1,
              item: { type: "user", text: message.text },
            }));
          return {
            exists: Effect.sync(() => sessions.has(name)),
            // A tool call of this harness carries the session's name.
            open: (opened) => Effect.sync(() => (record(opened?.model), name)),
            send: submit,
            steer: (text, sent) => submit(text, sent, true),
            // Nothing is ever queued: a message is stored at once.
            withdraw: () => Effect.void,
            prompt: (text, sent) =>
              Effect.as(submit(text, sent), { text: `echo: ${text}`, stopReason: "end_turn" }),
            interrupt: Effect.sync(() => {
              const session = sessions.get(name);
              if (session !== undefined) session.interrupts++;
            }),
            events: (read) =>
              Stream.suspend(() =>
                Stream.fromIterable<AI.SessionEvent>([
                  { type: "status", status: "idle", queued: [] },
                  ...entries()
                    .filter((entry) => entry.seq > (read?.after ?? 0))
                    .map((entry) => ({ type: "item" as const, ...entry })),
                ]),
              ),
            history: (read) =>
              Effect.sync(() => {
                const after = read?.after;
                const all =
                  read?.order === "desc"
                    ? entries()
                        .filter((entry) => after === undefined || entry.seq < after)
                        .reverse()
                    : entries().filter((entry) => after === undefined || entry.seq > after);
                const items = all.slice(0, read?.take ?? 50);
                const last = items.at(-1);
                return {
                  items,
                  ...(all.length > items.length && last !== undefined ? { next: last.seq } : {}),
                };
              }),
            delete: Effect.sync(() => void sessions.delete(name)),
          };
        },
      };
    }),
  );
  /**
   * Call a tool the way a harness does: JSON arguments in, and what the
   * model would read out (`structured` is the value, `isError` a declared failure).
   */
  const call = (
    name: string,
    parameters: unknown,
    callId = "call-1",
    conversationId = "c",
    sandbox: AI.Sandbox["Service"] = undefined as never,
  ) =>
    Effect.suspend(() => {
      const tool = tools.get(name)!;
      return callTool(tool.spec, tool.handler, parameters);
    }).pipe(
      Effect.provideService(AI.ToolCall, { conversationId, callId }),
      // The state of the session the call belongs to, kept in the harness's values.
      Effect.provideService(
        AI.ThreadStateStore,
        threadStateStoreOf(
          {
            get: (key) => Effect.sync(() => values.get(key)),
            put: (key, value) => Effect.sync(() => void values.set(key, value)),
          },
          conversationId,
        ),
      ),
      // The recording harness never opens a sandbox: a test that needs one passes it.
      Effect.provideService(AI.Sandbox, sandbox),
    );
  /** A session's sandbox as a harness gives it to a tool: `sandbox`, with what the session was granted. */
  const sandboxOf = (session: string, sandbox: AI.Sandbox["Service"]) =>
    granting(sandbox, grantsOf(grants, session));
  return { layer, sessions, opened, values, call, sandboxOf };
};
