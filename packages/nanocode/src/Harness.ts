import {
  makeHarness,
  type Engine,
  type EngineSession,
  type EngineSessionOptions,
  type SendOptions,
  type SessionState,
  type SessionEvent,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import { storedAs } from "@alchemy.run/ai/Process";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import type { LiveTool } from "@alchemy.run/ai/Session";
import { isTool, isToolTag } from "@alchemy.run/ai/Tool";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { AgentRuntime, Contracts } from "nanocode-ts";
import { transcript } from "./internal/history.ts";
import { messagesStream } from "./internal/model.ts";
import { store } from "./internal/store.ts";
import { toolset } from "./internal/tools.ts";
import { failure, Storage } from "./Runtime.ts";

interface Identity {
  id: string;
  model: string;
  active?: string;
}
const idle: SessionState = { status: "idle", queued: [] };

/**
 * Run AI.Process sessions on Nanocode's Claude backend. The process chooses
 * the Effect language model and tools. Each session has a separate SQLite GateLog.
 *
 * **Example:** Choose the harness for a process
 * ```ts
 * const Live = Nanocode.HarnessLive.pipe(Layer.provide(SqliteStorage("agents.db")))
 * ```
 *
 * @layer
 * @provides AI.Harness
 */
export const HarnessLive = makeHarness<Storage>("nanocode", ({ models, grants }) =>
  Effect.gen(function* () {
    const storage = yield* Storage;
    const { waitUntil } = storage;
    const sql = yield* storage.sql;
    const { tables, values, inbox } = store(sql);
    const context = yield* Effect.context<RuntimeContext>();
    const run = Effect.runPromiseWith(context);
    const sandboxes = Option.getOrUndefined(yield* Effect.serviceOption(Sandboxes));
    const sessions = new Map<string, EngineSession>();

    function make(name: string, options: EngineSessionOptions): EngineSession {
      const key = "session:" + name;
      let current: Identity | undefined;
      let agent: AgentRuntime.AgentRuntime | undefined;
      let state = idle;
      let driving = false;
      let inFlight: Promise<Contracts.Driven> | undefined;
      const waiters = new Map<string, ReturnType<typeof Promise.withResolvers<string>>>();
      let cursor = 0;
      let deleted = false;
      const followers = new Set<(event: SessionEvent) => void>();
      const emit = (event: SessionEvent) => {
        for (const listener of followers) listener(event);
      };
      const status = () => {
        const { live: _, ...rest } = state;
        return { type: "status" as const, ...rest };
      };
      const update = (next: SessionState) => {
        state = next;
        emit(status());
      };
      const live = (text: string, tools: readonly LiveTool[] = state.live?.tools ?? []) => {
        const live = { text, tools };
        state = { ...state, live };
        emit({ type: "live", ...live });
      };
      let tail = Promise.resolve();
      function locked<A>(f: () => Promise<A>) {
        const result = tail.then(async () => {
          if (deleted) throw new Error("Session was deleted");
          return f();
        });
        tail = result.then(
          () => {},
          () => {},
        );
        return result;
      }
      const closeIdle = async () => {
        if (driving || !agent) return;
        const runtime = agent;
        agent = undefined;
        await runtime.dispose();
      };
      const task = <A>(f: () => Promise<A>) =>
        Effect.tryPromise({
          try: () =>
            locked(async () => {
              try {
                return await f();
              } finally {
                await closeIdle();
              }
            }),
          catch: failure,
        });
      const identity = async () => {
        if (!current) {
          const raw = await run(values.get(key));
          if (raw) current = JSON.parse(raw) as Identity;
        }
        return current;
      };
      const findModel = (name: string) => {
        const model = models.find((m) => m.modelName === name);
        if (!model) throw new Error("Model is not registered: " + name);
        return model;
      };
      const submit = async (
        runtime: AgentRuntime.AgentRuntime,
        id: string,
        text: string,
        model?: string,
      ) => {
        const result = await runtime.submit(name, {
          request_id: id,
          prompt: text,
          metadata: { text, model },
        });
        if (result.submitted === "too_large" || result.submitted === "conflict") {
          await inbox(current!.id).clear(id);
          throw new Error(result.submitted);
        }
      };
      const ensureIdentity = async (model?: AnyModel) => {
        const existing = await identity();
        if (!existing) {
          const entry = {
            id: Contracts.sessionUuid(),
            model: findModel((model ?? options.model).modelName).modelName,
          };
          await run(values.put(key, JSON.stringify(entry)));
          current = entry;
        }
        return current!;
      };
      const open = async (model?: AnyModel) => {
        if (agent && !agent.closed) return agent;
        const entry = await ensureIdentity(model);
        const tools = await run(toolset(options.tools, name, "nc-" + entry.id, sandboxes, grants));
        const specs = tools.map((t) => t.spec);
        if (new Set(specs.map((t) => t.name)).size !== tools.length)
          throw new Error("Duplicate Nanocode tool name");
        const runtime = await AgentRuntime.instantiate(storage.module(), tables(entry.id).host, {});
        try {
          await runtime.open(
            {
              scope: name,
              session_id: entry.id,
              endpoint: "https://api.anthropic.com",
              provider: "claude",
              subscription: false,
              code_mode: false,
              claude_orchestration: "direct",
              subagents: false,
              web_search: false,
              tools: specs,
            },
            {
              instructions: options.instructions,
              dispatch: async (request, signal) => {
                const body = await new Response(
                  request.body instanceof Uint8Array ? request.body.slice() : request.body,
                ).json();
                const service = await run(findModel(entry.model));
                return run(
                  messagesStream(
                    service,
                    await run(storedAs(values, name)),
                    body,
                    specs,
                    live,
                    crypto.randomUUID(),
                  ),
                  {
                    signal,
                  },
                );
              },
              tools: {
                call: async (tool, input, signal, call) => {
                  const found = tools.find((t) => t.spec.name === tool);
                  if (!found) throw new Error("Unknown tool " + tool);
                  const progress = (status: LiveTool["status"], output?: string) => {
                    const others = state.live?.tools.filter((t) => t.callId !== call.call_id) ?? [];
                    live(state.live?.text ?? "", [
                      ...others,
                      {
                        callId: call.call_id,
                        name: tool,
                        input,
                        status,
                        output: output?.slice(-4096),
                      },
                    ]);
                  };
                  progress("in_progress");
                  try {
                    const result = await run(found.call(input, call.call_id, signal), { signal });
                    progress("completed", result.text);
                    return result.text;
                  } catch (error) {
                    progress("failed", String(error));
                    throw error;
                  }
                },
              },
            },
          );
          // GateLog can return an accepted prompt before its first persistent checkpoint.
          const journal = inbox(entry.id);
          for (const row of await journal.list()) {
            const turn = await runtime.turn(name, row.id);
            if (turn?.last_seq != null) await journal.clear(row.id);
            else if (!turn) await submit(runtime, row.id, row.text, row.model);
          }
          agent = runtime;
          return runtime;
        } catch (error) {
          await runtime.dispose();
          throw error;
        }
      };
      const queued = (turns: Contracts.TurnView[]) =>
        turns
          .filter((t) => t.report.request_id !== current?.active)
          .map((t) => ({
            id: t.report.request_id,
            text: String((t.metadata as { text: string }).text),
            delivery: "queue" as const,
          }));
      const reply = async (runtime: AgentRuntime.AgentRuntime, id: string) => {
        const report = (await runtime.turn(name, id))?.report;
        if (report?.status !== "completed")
          throw new Error(
            JSON.stringify(report?.error ?? report?.status ?? "Missing Nanocode turn"),
          );
        const entries = await transcript(runtime, name, 0, Infinity, id);
        return entries
          .flatMap(({ item }) => (item.type === "assistant" && item.text ? [item.text] : []))
          .join("\n");
      };
      const rejectAll = (error: unknown) => {
        for (const waiter of waiters.values()) waiter.reject(error);
        waiters.clear();
      };
      const finish = async (runtime: AgentRuntime.AgentRuntime, report: Contracts.TurnReport) => {
        await inbox(current!.id).clear(report.request_id);
        for (const entry of await transcript(runtime, name, cursor)) {
          cursor = entry.seq;
          emit({ type: "item", ...entry });
        }
        current!.active = undefined;
        await run(values.put(key, JSON.stringify(current)));
        const waiter = waiters.get(report.request_id);
        if (waiter) {
          waiters.delete(report.request_id);
          try {
            waiter.resolve(await reply(runtime, report.request_id));
          } catch (error) {
            waiter.reject(error);
          }
        }
        live("", []);
        return report.status === "completed"
          ? { ...idle, stopReason: "end_turn" as const }
          : report.status === "cancelled"
            ? { ...idle, stopReason: "cancelled" as const }
            : {
                ...idle,
                stopReason: "error" as const,
                error: JSON.stringify(report.error ?? report.status),
              };
      };
      const drain = async () => {
        let stopped = idle;
        let retries = 0;
        while (!deleted) {
          const step = await locked(async () => {
            const runtime = await open();
            const entry = current!;
            if (entry.active) {
              const previous = await runtime.turn(name, entry.active);
              if (previous?.last_seq != null) {
                stopped = await finish(runtime, previous.report);
                retries = 0;
              }
            }
            const turns = await runtime.pending(name);
            const next = turns[0];
            if (!next) {
              driving = false;
              rejectAll(new Error("Nanocode turn was withdrawn"));
              update(stopped);
              await closeIdle();
              return;
            }
            entry.active = next.report.request_id;
            const { model } = next.metadata as { model?: string };
            if (model) entry.model = model;
            await run(values.put(key, JSON.stringify(entry)));
            update({ status: "working", queued: queued(turns) });
            inFlight = runtime.drive(entry.active);
            return { runtime, result: inFlight };
          });
          if (!step) return;
          const result = await step.result;
          inFlight = undefined;
          if (!result.finished) {
            if (++retries > 8)
              throw new Error("Nanocode could not finish this turn after 8 retries");
            if (result.waiting || result.busy || result.retry)
              await run(Effect.sleep("500 millis"));
            continue;
          }
          retries = 0;
          const { report } = result.finished;
          stopped = await locked(() => finish(step.runtime, report));
        }
      };
      const start = () => {
        if (driving) return;
        driving = true;
        update({ status: "working", queued: [] });
        const work = drain()
          .catch(async (error) => {
            if (deleted) return;
            await locked(async () => {
              driving = false;
              inFlight = undefined;
              rejectAll(error);
              update({ ...idle, stopReason: "error", error: String(error) });
              await closeIdle();
            });
          })
          .catch((error) => {
            if (!deleted) update({ ...idle, stopReason: "error", error: String(error) });
          });
        waitUntil?.(work);
      };
      const send = (text: string, sent: SendOptions = {}, delivery: "prompt" | "queue" | "steer") =>
        task(async () => {
          const id = sent.requestId ?? crypto.randomUUID();
          if (sent.model && !models.includes(sent.model))
            throw new Error("Unregistered model " + sent.model.modelName);
          const runtime = await open(sent.model);
          const existing = await runtime.turn(name, id);
          if (existing?.last_seq != null)
            return { answer: delivery === "prompt" ? await reply(runtime, id) : "" };
          if (!existing) {
            if (
              delivery === "steer" &&
              ((await runtime.steered(id, text)) ||
                (driving && current?.active && (await runtime.steer(id, text, current.active))))
            )
              return { answer: "" };
            await inbox(current!.id).add(id, text, sent.model?.modelName);
            await submit(runtime, id, text, sent.model?.modelName);
          }
          if (driving) update({ ...state, queued: queued(await runtime.pending(name)) });
          let answer: Promise<string> | string = "";
          if (delivery === "prompt") {
            const waiter = waiters.get(id) ?? Promise.withResolvers<string>();
            waiters.set(id, waiter);
            answer = waiter.promise;
            void answer.catch(() => {});
          }
          start();
          return { answer };
        });
      const resume = async () => {
        if (!(await identity())) return;
        const runtime = await open();
        if (!driving && (await runtime.pending(name)).length) start();
        return runtime;
      };
      const stop = async () => {
        const entry = await identity();
        if (!entry?.active || (deleted && (!agent || agent.closed))) return;
        const runtime = await open();
        const result = await runtime.cancel(name, entry.active, {});
        if (result.dequeued || result.turn?.report.status === "cancelled") {
          await inbox(entry.id).clear(entry.active);
          if (!driving && !deleted) {
            entry.active = undefined;
            await run(values.put(key, JSON.stringify(entry)));
            if ((await runtime.pending(name)).length) start();
            else update({ ...idle, stopReason: "cancelled" });
          }
        } else if (!driving && !deleted && result.turn?.cancel_requested) start();
      };
      return {
        exists: task(async () => !!(await identity())),
        open: (opts) =>
          task(async () => {
            await ensureIdentity(opts?.model);
            return name;
          }),
        send: (text, opts) => Effect.asVoid(send(text, opts, "queue")),
        steer: (text, opts) => Effect.asVoid(send(text, opts, "steer")),
        prompt: (text, opts) =>
          Effect.flatMap(send(text, opts, "prompt"), ({ answer }) =>
            Effect.tryPromise({ try: async () => ({ text: await answer }), catch: failure }),
          ),
        interrupt: task(stop),
        withdraw: (id) =>
          task(async () => {
            const entry = await identity();
            if (entry && id !== entry.active) {
              const runtime = await open();
              const result = await runtime.cancel(name, id, {});
              if (result.dequeued || result.turn?.report.status === "cancelled") {
                await inbox(current!.id).clear(id);
                waiters.get(id)?.reject(new Error("Nanocode turn was withdrawn"));
                waiters.delete(id);
              }
              update({ ...state, queued: queued(await runtime.pending(name)) });
            }
          }),
        state: task(async () => {
          await resume();
          return state;
        }),
        history: ({
          after,
          take = 50,
          order,
        }: import("@alchemy.run/ai/Session").HistoryOptions = {}) =>
          task(async () => {
            const runtime = await resume();
            if (!runtime) return { items: [] };
            const all =
              order === "desc"
                ? (await transcript(runtime, name))
                    .filter((e) => after === undefined || e.seq < after)
                    .reverse()
                : await transcript(runtime, name, after, take + 1);
            const items = all.slice(0, take);
            return { items, next: all.length > take ? items.at(-1)?.seq : undefined };
          }),
        events: ({ after = 0 } = {}) =>
          Stream.callback((queue) =>
            Effect.acquireRelease(
              task(async () => {
                const runtime = await resume();
                const entries = runtime ? await transcript(runtime, name, after) : [];
                let seen = entries.at(-1)?.seq ?? after;
                const follow = (event: SessionEvent) => {
                  if (event.type === "item") {
                    if (event.seq <= seen) return;
                    seen = event.seq;
                  }
                  Queue.offerUnsafe(queue, event);
                };
                Queue.offerUnsafe(queue, status());
                for (const entry of entries) Queue.offerUnsafe(queue, { type: "item", ...entry });
                follow({ type: "live", text: "", tools: [], ...state.live });
                followers.add(follow);
                return follow;
              }),
              (follow) => Effect.sync(() => void followers.delete(follow)),
            ),
          ),
        delete: task(async () => {
          const row = await identity();
          if (!row) return;
          deleted = true;
          try {
            await stop();
            await inFlight?.catch(() => {});
            rejectAll(new Error("Session was deleted"));
            driving = false;
            await closeIdle();
            if (sandboxes) await run(sandboxes.remove("nc-" + row.id));
            await tables(row.id).remove(key);
            sessions.delete(name);
          } catch (error) {
            deleted = false;
            throw error;
          }
        }),
      };
    }
    return {
      values,
      toolName: (tool) => (isTool(tool) || isToolTag(tool) ? tool.toolName : String(tool)),
      session: (name, options) => {
        let session = sessions.get(name);
        if (!session) {
          session = make(name, options);
          sessions.set(name, session);
        }
        return session;
      },
    } satisfies Engine;
  }),
);
