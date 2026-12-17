import { CodeModeConvention } from "@alchemy.run/ai/CodeMode";
import {
  makeHarness,
  type Engine,
  type EngineOptions,
  type HarnessError,
  type Reply,
  type HistoryOptions,
  type EngineSession,
  type EngineSessionOptions,
  type SendOptions,
  type SessionState,
  type SessionEvent,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import { storedAs } from "@alchemy.run/ai/Process";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import type { LiveTool, SessionEntry } from "@alchemy.run/ai/Session";
import { isTool, isToolTag } from "@alchemy.run/ai/Tool";
import { makeCallback, type Callback } from "alchemy/Callback";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import { SecureRandom } from "effect/crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { AgentRuntime, Contracts } from "nanocode-ts";
import { transcript } from "./internal/history.ts";
import { messagesStream } from "./internal/model.ts";
import { recoverCalls } from "./internal/recovery.ts";
import { store } from "./internal/store.ts";
import { modelCall, timings, type SessionMetric, type Metric } from "./internal/telemetry.ts";
import { toolset } from "./internal/tools.ts";
import { Native, ToolSession } from "./Native.ts";
import { failure, sqlHost, Storage } from "./Runtime.ts";

interface Identity {
  id: string;
  model: string;
  native?: { provider: Contracts.ModelProvider; model: string };
  active?: string;
  size?: number;
  cwd?: string;
}
const accepted = Effect.succeed({ text: "" });
const idle: SessionState = { status: "idle", queued: [] };

export interface HarnessOptions {
  /** Native cell fetch policy. By default cells cannot make HTTP requests through the host. */
  readonly fetch?: Contracts.RuntimeOptions["fetch"];
  /** Prices per million tokens, by Alchemy model tag. Omit to report counts without cost. */
  readonly pricing?: Readonly<
    Record<string, { readonly input: number; readonly cached?: number; readonly output: number }>
  >;
  /** Per-session counters and timings. No prompts, tool inputs or outputs are sent. */
  readonly onMetric?: (event: SessionMetric) => void;
  /** Reconcile an external call by session_id and call_id after a crash. */
  readonly recover?: (
    name: string,
    signal: AbortSignal,
    context: Contracts.ToolCallContext,
  ) => Promise<unknown> | Effect.Effect<unknown, unknown, RuntimeContext>;
}

interface Session {
  runtime: AgentRuntime.AgentRuntime;
  entry: Identity;
  inbox: ReturnType<ReturnType<typeof store>["tables"]>["inbox"];
  reusable: boolean;
  receipts: boolean;
}

/** Configure session metrics and recovery of uncertain writes for an AI.Process harness. */
export const harness = (options: HarnessOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const pool: { idle?: Session; closed: boolean } = { closed: false };
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          pool.closed = true;
          const idle = pool.idle;
          pool.idle = undefined;
          await idle?.runtime.dispose();
        }),
      );
      return makeHarness<Storage>("nanocode", (engine) => makeEngine(engine, options, pool));
    }),
  ).pipe(Layer.merge(Layer.succeed(CodeModeConvention, { kind: "native", engine: "nanocode" })));

async function denyCellFetch(): Promise<Response> {
  throw new Error("Cell fetch disabled");
}

function makeEngine(
  { models, grants, resume: restore }: EngineOptions,
  { recover, onMetric, pricing, fetch = denyCellFetch }: HarnessOptions,
  pool: { idle?: Session; closed: boolean },
) {
  return Effect.gen(function* () {
    const storage = yield* Storage;
    const { waitUntil } = storage;
    const sql = yield* sqlHost(storage);
    const { tables, values } = store(sql);
    const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
    const sandboxes = Option.getOrUndefined(yield* Effect.serviceOption(Sandboxes));
    const sessions = new Map<string, EngineSession>();

    let alarm: Callback<string> | undefined;
    const setup = yield* Effect.serviceOption(InstanceSetup);
    if (storage.callbacks && Option.isSome(setup)) {
      const callbacks = storage.callbacks;
      setup.value.add(
        Effect.gen(function* () {
          alarm = yield* makeCallback(
            "nanocode:resume",
            Effect.fn(function* (name: string) {
              const session = yield* restore(name);
              if (session.state) yield* session.state;
            }, Effect.orDie),
          ).pipe(Effect.provide(callbacks));
        }),
      );
    }

    function make(name: string, options: EngineSessionOptions): EngineSession {
      const key = "session:" + name;
      let current: Identity | undefined;
      let opened: Session | undefined;
      const metric = (event: Metric) => {
        if (!onMetric || !current?.active) return;
        try {
          onMetric({
            ...event,
            sessionId: current.id,
            requestId: current.active,
            model: current.model,
          });
        } catch {
          // A telemetry sink cannot change the outcome of an external write.
        }
      };
      const timing = onMetric && timings(metric);
      let state = idle;
      let driving = false;
      let wake = Deferred.makeUnsafe<void>();
      let inFlight: Promise<Contracts.Driven> | undefined;
      const waiters = new Map<string, Deferred.Deferred<Reply, HarnessError>>();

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
        if (text) timing?.text();
        const live = { text, tools };
        state = { ...state, live };
        emit({ type: "live", ...live });
      };
      const lock = Semaphore.makeUnsafe(1);
      const closeIdle = async () => {
        if (driving || !opened) return;
        const session = opened;
        opened = undefined;
        if (
          !deleted &&
          !pool.closed &&
          session.reusable &&
          session.runtime.reusable &&
          !session.entry.active
        ) {
          const previous = pool.idle;
          pool.idle = session;
          await previous?.runtime.dispose();
        } else await session.runtime.dispose();
      };
      const task = <A>(f: () => Promise<A>) =>
        Effect.tryPromise({
          try: async () => {
            if (deleted) throw new Error("Session was deleted");
            try {
              return await f();
            } finally {
              await closeIdle();
            }
          },
          catch: failure,
        }).pipe(lock.withPermits(1), Effect.uninterruptible);
      const save = (entry: Identity) => run(values.put(key, JSON.stringify(entry)));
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
        { runtime, inbox }: Session,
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
          await inbox.clear(id);
          throw new Error(result.submitted);
        }
      };
      const resolveModel = async (name: string, entry?: Identity) => {
        const model = await run(findModel(name));
        const native = model.options instanceof Native ? model.options : undefined;
        if (
          entry &&
          ((entry.native && entry.model !== name) ||
            entry.native?.provider !== native?.identity.provider ||
            entry.native?.model !== native?.identity.model)
        )
          throw new Error(
            "Choose a new session key to change the Nanocode backend or native model",
          );
        return { model, native };
      };
      const ensureIdentity = async (model?: AnyModel) => {
        const existing = await identity();
        if (existing) return existing;
        const selected = (model ?? options.model).modelName;
        const entry = {
          id: Contracts.sessionUuid(),
          model: selected,
          size: 0,
          native: (await resolveModel(selected)).native?.identity,
        };
        await save(entry);
        current = entry;
        return entry;
      };
      const connect = async (entry: Identity) => {
        const { model, native } = await resolveModel(entry.model, entry);
        const { host, inbox, calls } = tables(entry.id);
        const acting = await run(storedAs(values, name));
        const { specs, tools, codeMode, workspace } = await run(
          toolset(
            options.tools,
            name,
            "nc-" + entry.id,
            sandboxes,
            grants,
            native?.config.workspace,
            entry.cwd,
            (tool) => {
              timing?.tool(tool);
              const others = state.live?.tools.filter((t) => t.callId !== tool.callId) ?? [];
              live(state.live?.text ?? "", [...others, tool]);
            },
          ).pipe(Effect.provideService(ToolSession, { name, id: entry.id, acting })),
        );
        if (workspace && !native?.config.workspace) entry.cwd = workspace.root;
        const dispatch: Contracts.RuntimeOptions["dispatch"] = async (request, signal, timing) => {
          if (native && request.provider === null) return native.dispatch(request, signal, timing);
          if (native)
            return run(
              Effect.tryPromise({
                try: () => native.dispatch(request, signal, timing),
                catch: failure,
              }).pipe(model.round(acting)),
              { signal },
            );
          const body = await new Response(
            request.body instanceof Uint8Array ? request.body.slice() : request.body,
          ).json();
          const selected = await run(findModel(entry.model));
          return run(messagesStream(selected, acting, body, live, signal), { signal });
        };
        const config: Contracts.AgentConfiguration = {
          scope: name,
          session_id: entry.id,
          ...(native?.config ?? {
            endpoint: "https://api.anthropic.com",
            provider: "claude",
            subscription: false,
            code_mode: codeMode,
            claude_orchestration: codeMode ? "code_mode" : "direct",
            subagents: false,
            web_search: false,
          }),
          tools: specs,
          workspace: workspace?.root,
        };
        if (
          config.provider === "pi" &&
          !specs.length &&
          !config.workspace &&
          !config.mcp_servers?.length
        )
          config.code_mode ??= false;
        const orchestration =
          config.provider === "codex" ? config.codex_orchestration : config.claude_orchestration;
        if (codeMode && (config.code_mode === false || orchestration === "direct"))
          throw new Error("AI.CodeMode requires Nanocode Code Mode orchestration");
        if (codeMode) config.code_mode = true;
        const cells =
          config.code_mode !== false &&
          (config.provider === "claude" || config.provider === "codex") &&
          orchestration !== "direct";
        const uncertain = new Set<string>();
        const lookupReceipt: typeof tools.recover = recover
          ? async (name, signal, context) => {
              const event = { type: "recovery" as const, name, callId: context.call_id };
              try {
                const lookup = recover(name, signal, context);
                const result = await (Effect.isEffect(lookup) ? run(lookup, { signal }) : lookup);
                metric({
                  ...event,
                  outcome:
                    result === undefined || result === Contracts.running ? "unknown" : "confirmed",
                });
                return result;
              } catch (error) {
                metric({ ...event, outcome: "failed" });
                throw error;
              }
            }
          : undefined;
        const receipts =
          !cells && specs.some((spec) => spec.effect === "external") && lookupReceipt;
        const bridge = receipts
          ? await recoverCalls(
              calls,
              receipts,
              tools,
              specs,
              () => entry.active,
              uncertain,
              dispatch,
            )
          : { tools: { ...tools, recover: lookupReceipt }, dispatch };
        const runtime = await AgentRuntime.instantiate(storage.module(), host, {
          wake: () => Deferred.doneUnsafe(wake, Effect.void),
        });
        try {
          await runtime.open(config, {
            instructions: options.instructions,
            fetch,
            workspace: workspace?.host,
            ...bridge,
          });
          const session = {
            runtime,
            inbox,
            entry,
            receipts: !!receipts,
            reusable: !waitUntil && !recover && !acting && !options.tools.length && !workspace,
          };
          if (entry.active) {
            metric({ type: "resume" });
            if (
              receipts &&
              native &&
              Contracts.wireProvider(native.identity.provider, native.identity.model) === "codex"
            ) {
              // Responses API outputs have no error flag. GateLog records the result status.
              for (const { item } of await transcript(runtime, name, entry.active))
                if (item.type === "tool" && item.isError) uncertain.add(item.callId);
            }
          }
          if (entry.size === undefined && !entry.active) {
            const entries = await transcript(runtime, name);
            await tables(entry.id).history.commit(
              entries,
              key,
              JSON.stringify({ ...entry, size: entries.length }),
            );
            entry.size = entries.length;
          }
          for (const row of await inbox.list()) {
            const turn = await runtime.turn(name, row.id);
            if (turn?.last_seq != null && row.id !== entry.active) await inbox.clear(row.id);
            else if (!turn) await submit(session, row.id, row.text, row.model);
          }
          return session;
        } catch (error) {
          await runtime.dispose();
          throw error;
        }
      };
      const open = async (model?: AnyModel) => {
        if (opened && !opened.runtime.closed) return opened;
        const entry = await ensureIdentity(model);
        if (pool.idle?.entry === entry) {
          const idle = pool.idle;
          pool.idle = undefined;
          if (!idle.runtime.closed) {
            opened = idle;
            return opened;
          }
        }
        opened = await connect(entry);
        return opened;
      };
      const queued = (turns: Contracts.TurnView[]) =>
        turns
          .filter((t) => t.report.request_id !== current?.active)
          .map((t) => ({
            id: t.report.request_id,
            text: String((t.metadata as { text: string }).text),
            delivery: "queue" as const,
          }));
      const reply = (report: Contracts.TurnReport, entries: readonly SessionEntry[]): Reply => {
        if (report.status !== "completed")
          throw new Error(JSON.stringify(report.error ?? report.status));

        const text = entries
          .flatMap(({ item }) => (item.type === "assistant" && item.text ? [item.text] : []))
          .join("\n");
        return { text };
      };
      const rejectAll = (error: unknown) => {
        const failed = Effect.fail(failure(error));
        for (const waiter of waiters.values()) Deferred.doneUnsafe(waiter, failed);
        waiters.clear();
      };
      const finish = async (
        { runtime, entry, receipts }: Session,
        report: Contracts.TurnReport,
      ) => {
        const calls: Metric[] = [];
        const entries = await transcript(
          runtime,
          name,
          entry.size === undefined ? undefined : report.request_id,
          entry.size,
          onMetric &&
            ((event) => {
              if (event.request_id !== report.request_id) return;
              const call = modelCall(event, pricing?.[entry.model]);
              if (call) calls.push(call);
            }),
        );
        const answer =
          entry.size === undefined && waiters.has(report.request_id)
            ? await transcript(runtime, name, report.request_id)
            : entries;
        const size = (entry.size ?? 0) + entries.length;
        const { history } = tables(entry.id);
        await history.commit(
          entries,
          key,
          JSON.stringify({ ...entry, size, active: undefined }),
          report.request_id,
          receipts,
        );
        for (const call of calls) metric(call);
        timing?.finish(report.status, runtime.memoryBytes);
        entry.size = size;
        entry.active = undefined;
        for (const item of entries) emit({ type: "item", ...item });
        const waiter = waiters.get(report.request_id);
        if (waiter) {
          waiters.delete(report.request_id);
          try {
            Deferred.doneUnsafe(waiter, Effect.succeed(reply(report, answer)));
          } catch (error) {
            Deferred.doneUnsafe(waiter, Effect.fail(failure(error)));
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
          const step = await run(
            task(async () => {
              const session = await open();
              const { runtime, entry } = session;
              if (entry.active) {
                const previous = await runtime.turn(name, entry.active);
                if (previous?.last_seq != null) {
                  stopped = await finish(session, previous.report);
                  retries = 0;
                }
              }
              const turns = await runtime.pending(name);
              const next = turns[0];
              if (!next) {
                if (alarm) await run(alarm.cancel(name));
                driving = false;
                rejectAll(new Error("Nanocode turn was withdrawn"));
                update(stopped);
                return;
              }
              const { model } = next.metadata as { model?: string };
              if (model && model !== entry.model) await resolveModel(model, entry);
              entry.active = next.report.request_id;
              if (model) entry.model = model;
              await save(entry);
              update({ status: "working", queued: queued(turns) });
              wake = Deferred.makeUnsafe<void>();
              timing?.start();
              inFlight = runtime.drive(entry.active);
              return { session, result: inFlight };
            }),
          );
          if (!step) return;
          const result = await step.result;
          inFlight = undefined;
          if (!result.finished) {
            metric({
              type: "retry",
              attempt: retries + 1,
              reason: result.retry
                ? "retry"
                : result.busy
                  ? "busy"
                  : result.waiting
                    ? "waiting"
                    : result.resumed
                      ? "resumed"
                      : "idle",
            });
            if (result.retry || result.busy) {
              if (++retries > 8)
                throw new Error("Nanocode could not finish this turn after 8 retries");
              await run(Effect.sleep("500 millis"));
            } else {
              retries = 0;
              if (result.waiting || result.idle)
                await run(wake.pipe(Deferred.await, Effect.timeoutOption("500 millis")));
            }
            continue;
          }
          retries = 0;
          const { report } = result.finished;
          stopped = await run(task(() => finish(step.session, report)));
        }
      };
      const start = () => {
        if (driving) return;
        driving = true;
        update({ status: "working", queued: [] });
        const work = drain()
          .catch(async (error) => {
            if (deleted) return;
            await run(
              task(async () => {
                driving = false;
                inFlight = undefined;
                rejectAll(error);
                update({ ...idle, stopReason: "error", error: String(error) });
                if (alarm) await run(alarm.cancel(name));
              }),
            );
          })
          .catch((error) => {
            if (!deleted) update({ ...idle, stopReason: "error", error: String(error) });
          });
        waitUntil?.(work);
      };
      const send = (text: string, sent: SendOptions = {}, delivery: "prompt" | "queue" | "steer") =>
        task(async () => {
          const id = sent.requestId ?? SecureRandom.uuidV4Unsafe();
          if (sent.model && !models.includes(sent.model))
            throw new Error("Unregistered model " + sent.model.modelName);
          const session = await open(sent.model);
          const { runtime, entry, inbox } = session;
          const existing = await runtime.turn(name, id);
          if (existing?.last_seq != null) {
            if (entry.active === id && !driving) start();
            return delivery === "prompt"
              ? Effect.succeed(reply(existing.report, await transcript(runtime, name, id)))
              : accepted;
          }
          if (!existing) {
            if (sent.model) await resolveModel(sent.model.modelName, entry);
            if (
              delivery === "steer" &&
              ((await runtime.steered(id, text)) ||
                (driving && entry.active && (await runtime.steer(id, text, entry.active))))
            )
              return accepted;
          }
          if (alarm && !driving)
            await run(alarm.schedule(name, { every: "10 seconds", payload: name }));
          if (!existing) {
            await inbox.add(id, text, sent.model?.modelName);
            await submit(session, id, text, sent.model?.modelName);
          }
          if (driving) update({ ...state, queued: queued(await runtime.pending(name)) });
          start();
          if (delivery !== "prompt") return accepted;
          const waiter = waiters.get(id) ?? Deferred.makeUnsafe<Reply, HarnessError>();
          waiters.set(id, waiter);
          return Deferred.await(waiter);
        });
      const resume = async () => {
        const entry = await identity();
        if (!entry) return;
        if (
          !driving &&
          !entry.active &&
          entry.size !== undefined &&
          !(await tables(entry.id).inbox.pending())
        )
          return;
        const { runtime } = await open();
        if (!driving && (entry.active || (await runtime.pending(name)).length)) start();
        return runtime;
      };
      const read = async (after?: number, limit = -1, desc = false) => {
        const runtime = await resume();
        const entry = current;
        if (!entry) return [];
        const saved = entry.size ? await tables(entry.id).history.page(after, limit, desc) : [];
        if (!entry.active || !runtime || (!desc && saved.length === limit)) return saved;
        const tail = await transcript(
          runtime,
          name,
          entry.size === undefined ? undefined : entry.active,
          entry.size,
        );
        const recent = tail.filter(
          ({ seq }) => after === undefined || (desc ? seq < after : seq > after),
        );
        const items = desc ? recent.reverse().concat(saved) : saved.concat(recent);
        return limit < 0 ? items : items.slice(0, limit);
      };
      const stop = async () => {
        const entry = await identity();
        if (!entry?.active || (deleted && (!opened || opened.runtime.closed))) return;
        const session = await open();
        const { runtime, inbox } = session;
        const result = await runtime.cancel(name, entry.active, {});
        if (result.dequeued || result.turn?.report.status === "cancelled") {
          await inbox.clear(entry.active);
          if (!driving && !deleted) {
            if (result.turn) await finish(session, result.turn.report);
            else {
              entry.active = undefined;
              await save(entry);
            }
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
        prompt: (text, opts) => Effect.flatten(send(text, opts, "prompt")),
        interrupt: task(stop),
        withdraw: (id) =>
          task(async () => {
            const entry = await identity();
            if (entry && id !== entry.active) {
              const { runtime, inbox } = await open();
              const result = await runtime.cancel(name, id, {});
              if (result.dequeued || result.turn?.report.status === "cancelled") {
                await inbox.clear(id);
                const waiter = waiters.get(id);
                if (waiter)
                  Deferred.doneUnsafe(waiter, Effect.fail(failure("Nanocode turn was withdrawn")));
                waiters.delete(id);
              }
              update({ ...state, queued: queued(await runtime.pending(name)) });
            }
          }),
        state: task(async () => {
          await resume();
          if (!driving && alarm) await run(alarm.cancel(name));
          return state;
        }),
        history: ({ after, take = 50, order }: HistoryOptions = {}) =>
          task(async () => {
            const all = await read(after, take + 1, order === "desc");
            const items = all.slice(0, take);
            return { items, next: all.length > take ? items.at(-1)?.seq : undefined };
          }),
        events: ({ after = 0 } = {}) =>
          Stream.callback((queue) =>
            Effect.acquireRelease(
              task(async () => {
                const entries = await read(after);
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
            if (pool.idle?.entry === row) {
              opened = pool.idle;
              pool.idle = undefined;
            }
            await stop();
            await inFlight?.catch(() => {});
            rejectAll(new Error("Session was deleted"));
            driving = false;
            await closeIdle();
            if (sandboxes) await run(sandboxes.remove("nc-" + row.id));
            await tables(row.id).remove(key);
            if (alarm) await run(alarm.cancel(name));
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
  });
}

/**
 * Run AI.Process sessions on Nanocode. The process chooses
 * the model and tools. Each session has a separate SQLite GateLog.
 *
 * **Example:** Choose the harness for a process
 * ```ts
 * const Live = Nanocode.HarnessLive.pipe(Layer.provide(SqliteStorage("agents.db")))
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @provides AI.CodeModeConvention
 */
export const HarnessLive = harness();
