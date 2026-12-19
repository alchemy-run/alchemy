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
import type { SessionLive, SessionEntry } from "@alchemy.run/ai/Session";
import { ThreadStateStore, threadStateStoreOf } from "@alchemy.run/ai/ThreadState";
import { isTool, isToolTag } from "@alchemy.run/ai/Tool";
import { makeCallback, type Callback } from "alchemy/Callback";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { bytesToBase64 } from "alchemy/Util/base64";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { type AgentRuntime, Contracts } from "nanocode-ts";
import { ModelUnavailable, RecoveryError } from "./Errors.ts";
import { itemOf, Progress, publishedProgress } from "./internal/history.ts";
import { messagesStream } from "./internal/model.ts";
import { recoverCalls } from "./internal/recovery.ts";
import * as Retry from "./internal/retry.ts";
import { store } from "./internal/store.ts";
import { modelCall, timings, type SessionMetric, type Metric } from "./internal/telemetry.ts";
import { toolset } from "./internal/tools.ts";
import { Native, ToolSession } from "./Native.ts";
import { failure, open as openRuntime, sqlHost, Storage } from "./Runtime.ts";
import type { Subagents } from "./Subagents.ts";
import { record } from "./Telemetry.ts";

export interface ImageAttachment {
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly data: Uint8Array;
}

type Input = SendOptions & { readonly images?: readonly ImageAttachment[] };

export interface ManagedSession extends EngineSession {
  readonly snapshot: Effect.Effect<Contracts.Snapshotted, HarnessError, RuntimeContext>;
  readonly compact: Effect.Effect<Contracts.Compacted, HarnessError, RuntimeContext>;
  readonly preconnect: Effect.Effect<void, HarnessError, RuntimeContext>;
  readonly sideQuestion: (
    question: string,
  ) => Effect.Effect<Contracts.SideAnswer, HarnessError, RuntimeContext>;
  /** Set thinking and service tier before the first turn. GateLog replays the original settings. */
  readonly settings: (
    settings: Contracts.RuntimeSettings,
  ) => Effect.Effect<void, HarnessError, RuntimeContext>;
  readonly send: (text: string, options?: Input) => ReturnType<EngineSession["send"]>;
  readonly prompt: (text: string, options?: Input) => ReturnType<EngineSession["prompt"]>;
  /** The session's child agents, under its lock. */
  readonly subagents: Subagents;
}

interface Identity {
  id: string;
  model: string;
  native?: { provider: Contracts.ModelProvider; model: string };
  settings?: Contracts.RuntimeSettings;
  active?: string;
  cancelling?: string;
  size: number;
  usage?: SessionState["usage"];
  stopReason?: SessionState["stopReason"];
  error?: string;
  paused?: boolean;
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
  /** Emit Effect metrics and a span for each native drive attempt. Off by default. */
  readonly telemetry?: boolean;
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
  dispose: () => Promise<void>;
  entry: Identity;
  inbox: ReturnType<ReturnType<typeof store>["tables"]>["inbox"];
  reusable: boolean;
  receipts: boolean;
}

interface Pool {
  scope: Scope.Scope;
  idle?: Session;
  closed: boolean;
}

const attempt = <A>(call: () => PromiseLike<A>) => Effect.tryPromise({ try: call, catch: failure });
const refuse = (message: string) => Effect.fail(failure(new Error(message)));

const transcript = Effect.fnUntraced(function* (
  agent: Pick<AgentRuntime.AgentRuntime, "page">,
  scope: string,
  requestId?: string,
  ordinal = 0,
  observe?: (event: Contracts.LoggedEvent) => void,
) {
  const items: SessionEntry[] = [];
  const steers = new Set<string>();
  let cursor = 0;
  while (true) {
    const from = cursor;
    const page = yield* attempt(() => agent.page(scope, from, 128, requestId));
    for (const event of page.events) {
      observe?.(event);
      const item = itemOf(event, steers);
      if (item) items.push({ seq: ++ordinal, item });
    }
    if (!page.has_more) return items;
    if (page.next_cursor <= cursor) return yield* refuse("Nanocode log cursor did not advance");
    cursor = page.next_cursor;
  }
});

/** Configure session metrics and recovery of uncertain writes for an AI.Process harness. */
export const harness = (options: HarnessOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const pool: Pool = { scope: yield* Effect.scope, closed: false };
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          pool.closed = true;
          const idle = pool.idle;
          pool.idle = undefined;
          await idle?.dispose();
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
  { recover, onMetric, pricing, telemetry, fetch = denyCellFetch }: HarnessOptions,
  pool: Pool,
) {
  return Effect.gen(function* () {
    const base = yield* Storage;
    const claimed = base.harness ? yield* Effect.promise(base.harness) : undefined;
    const storage = claimed ? { ...base, ...claimed } : base;
    const { waitUntil } = storage;
    const sql = yield* sqlHost(storage);
    const { tables, values } = store(sql, claimed?.prefix);
    const context = yield* Effect.context<RuntimeContext>();
    const run = Effect.runPromiseWith(context);
    const emitMetric = telemetry ? Effect.runSyncWith(context) : undefined;
    const metered = emitMetric ?? onMetric;
    const sandboxes = Option.getOrUndefined(yield* Effect.serviceOption(Sandboxes));
    const sessions = new Map<string, ManagedSession>();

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

    function make(name: string, options: EngineSessionOptions): ManagedSession {
      const key = "session:" + name;
      let current: Identity | undefined;
      let opened: Session | undefined;
      const metric = (event: Metric) => {
        if (!metered || !current?.active) return;
        try {
          const sample = {
            ...event,
            sessionId: current.id,
            requestId: current.active,
            model: current.model,
          };
          emitMetric?.(record(sample));
          onMetric?.(sample);
        } catch {
          // A telemetry sink cannot change the outcome of an external write.
        }
      };
      const timing = metered && timings(metric);
      let state = idle;
      let driving = false;
      let wake = Deferred.makeUnsafe<void>();
      let interrupted = Deferred.makeUnsafe<void>();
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
      const live = (live: SessionLive) => {
        if (live.text) timing?.text();
        state = { ...state, live };
        emit({ type: "live", ...live });
      };
      const progress = new Progress();
      const observe = (events: Contracts.LoggedEvent[], stored = false) => {
        for (const event of events) {
          if (!driving || event.request_id !== current?.active) continue;
          const next = progress.update(
            event,
            stored,
            state.live,
            timing && ((tool) => timing.tool(tool)),
          );
          if (next) live(next);
        }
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
          await previous?.dispose();
        } else await session.dispose();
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
          if (raw) {
            current = JSON.parse(raw) as Identity;
            if (current.error) state = { ...idle, stopReason: "error", error: current.error };
            else if (current.stopReason)
              state = { ...idle, stopReason: current.stopReason, usage: current.usage };
          }
        }
        return current;
      };
      const findModel = (name: string) => {
        const model = models.find((m) => m.modelName === name);
        if (!model)
          throw new ModelUnavailable({ model: name, detail: "Model is not registered: " + name });
        return model;
      };
      const submit = async (
        { runtime, inbox }: Session,
        id: string,
        text: string,
        model?: string,
        images?: string[],
      ) => {
        const result = await runtime.submit(name, {
          request_id: id,
          prompt: text,
          images,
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
          throw new ModelUnavailable({
            model: name,
            detail: "Choose a new session key to change the Nanocode backend or native model",
          });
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
      // Published sequence numbers differ from GateLog page offsets. Use the same
      // stored order for followers and for replay after a reconnect.
      let pendingRead = false;
      let revision = 0;
      const published = (events: Contracts.LoggedEvent[]) => {
        observe(events, true);
        revision++;
        notify();
      };
      const notify = () => {
        const session = opened;
        const id = session?.entry.active;
        if (!session || !id || pendingRead || !followers.size) return;
        pendingRead = true;
        queueMicrotask(() => {
          void run(
            task(async () => {
              pendingRead = false;
              if (
                !followers.size ||
                opened !== session ||
                session.runtime.closed ||
                session.entry.active !== id
              )
                return;
              const { size } = session.entry;
              const entries = await run(
                transcript(session.runtime, name, size === undefined ? undefined : id, size),
              );
              for (const item of entries) emit({ type: "item", ...item });
            }),
          ).catch(() => {
            pendingRead = false;
          });
        });
      };
      const connect = async (
        entry: Identity,
        scope: Scope.Closeable,
        dispose: Session["dispose"],
      ) => {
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
          ).pipe(
            Scope.provide(scope),
            Effect.provideService(ThreadStateStore, threadStateStoreOf(values, name)),
            Effect.provideService(ToolSession, { name, id: entry.id, acting }),
          ),
        );
        if (workspace && !native?.config.workspace) entry.cwd = workspace.root;
        const services = native?.services?.({ name, id: entry.id, acting });
        const socket = services?.socket;
        const authorized = <A>(send: () => Promise<A>, signal?: AbortSignal) =>
          run(Effect.tryPromise({ try: send, catch: failure }).pipe(model.round(acting)), {
            signal,
          });
        const dispatch: Contracts.RuntimeOptions["dispatch"] = async (request, signal, timing) => {
          if (native) {
            const send = () => native.dispatch(request, signal, timing);
            return request.provider === null ? send() : authorized(send, signal);
          }
          const body = (await new Response(
            request.body instanceof Uint8Array ? request.body.slice() : request.body,
          ).json()) as Parameters<typeof messagesStream>[2];
          const selected = await run(findModel(entry.model));
          return run(messagesStream(selected, acting, body, signal), { signal });
        };
        const config: Contracts.AgentConfiguration = {
          live_deltas: true,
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
          ...entry.settings,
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
                throw new RecoveryError({
                  message: "Failed to recover Nanocode tool " + name,
                  cause: error,
                });
              }
            }
          : undefined;
        const receipts = specs.some((spec) => spec.effect === "external") && lookupReceipt;
        const bridge = receipts
          ? await recoverCalls(
              calls,
              receipts,
              tools,
              specs,
              () => entry.active,
              uncertain,
              dispatch,
              // recoverCalls rethrows into the SDK's dispatch, which reports the log's own error.
              () => run(Effect.mapError(transcript(runtime, name), (error) => error.cause)),
            )
          : { tools: { ...tools, recover: lookupReceipt }, dispatch };
        const runtime: AgentRuntime.AgentRuntime = await run(
          openRuntime(
            config,
            {
              instructions: options.instructions,
              fetch,
              workspace: workspace?.host,
              mcp: services?.mcp,
              // Recovery reconciles external tool receipts in the HTTP request body.
              socket:
                socket && !receipts
                  ? {
                      open: (request, signal, timing) =>
                        authorized(() => socket.open(request, signal, timing), signal),
                      // A warm connection still needs authorization for each send.
                      admit: (origin, subagent) => authorized(() => socket.admit(origin, subagent)),
                      release: socket.release?.bind(socket),
                    }
                  : undefined,
              ...bridge,
            },
            {
              wake: () => Deferred.doneUnsafe(wake, Effect.void),
              reads: publishedProgress,
              live: observe,
              published,
            },
          ).pipe(Effect.provideService(Storage, { ...storage, sql: host }), Scope.provide(scope)),
        );
        const session = {
          runtime,
          dispose,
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
            for (const { item } of await run(transcript(runtime, name, entry.active)))
              if (item.type === "tool" && item.isError) uncertain.add(item.callId);
          }
        }
        for (const row of await inbox.list()) {
          const turn = await runtime.turn(name, row.id);
          if (turn?.last_seq != null && row.id !== entry.active) await inbox.clear(row.id);
          else if (!turn) await submit(session, row.id, row.text, row.model, row.images);
        }
        return session;
      };
      const open = async (model?: AnyModel) => {
        if (!waitUntil && pool.closed) throw new Error("Nanocode harness is closed");
        if (opened && !opened.runtime.closed) return opened;
        if (opened) {
          await opened.dispose();
          opened = undefined;
        }
        const entry = await ensureIdentity(model);
        if (pool.idle?.entry === entry) {
          const idle = pool.idle;
          pool.idle = undefined;
          if (!idle.runtime.closed) {
            opened = idle;
            return opened;
          }
          await idle.dispose();
        }
        // A Durable Object outlives its setup layer. Its drain closes the scope under waitUntil.
        const scope = waitUntil ? Scope.makeUnsafe() : Scope.forkUnsafe(pool.scope);
        const dispose = () => run(Scope.close(scope, Exit.void));
        try {
          opened = await connect(entry, scope, dispose);
        } catch (error) {
          await dispose();
          throw error;
        }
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
        const calls: Extract<Metric, { type: "model" }>[] = [];
        const entries = await run(
          transcript(runtime, name, report.request_id, entry.size, (event) => {
            if (event.request_id !== report.request_id) return;
            const call = modelCall(event, pricing?.[entry.model]);
            if (call) calls.push(call);
          }),
        );
        const size = entry.size + entries.length;
        const { history } = tables(entry.id);
        const error =
          report.status === "completed" || report.status === "cancelled"
            ? undefined
            : JSON.stringify(report.error ?? report.status);
        const last = calls.at(-1);
        const used = last && last.inputTokens + last.outputTokens;
        const model = models.find((m) => m.modelName === entry.model);
        const selected = model && Option.getOrUndefined(Context.getOption(context, model));
        const usage = used
          ? { used, size: selected?.options.contextWindow ?? entry.usage?.size ?? 128_000 }
          : entry.usage;
        const stopReason: SessionState["stopReason"] =
          error !== undefined
            ? "error"
            : report.status === "cancelled" || entry.cancelling === report.request_id
              ? "cancelled"
              : "end_turn";
        const checkpoint = {
          stopReason,
          usage,
          size,
          active: undefined,
          cancelling: undefined,
          paused: undefined,
          error,
        };
        await history.commit(
          entries,
          key,
          JSON.stringify({ ...entry, ...checkpoint }),
          report.request_id,
          receipts,
        );
        for (const call of calls) metric(call);
        timing?.finish(report.status, runtime.memoryBytes);
        Object.assign(entry, checkpoint);
        for (const item of entries) emit({ type: "item", ...item });
        const waiter = waiters.get(report.request_id);
        if (waiter) {
          waiters.delete(report.request_id);
          try {
            Deferred.doneUnsafe(waiter, Effect.succeed(reply(report, entries)));
          } catch (error) {
            Deferred.doneUnsafe(waiter, Effect.fail(failure(error)));
          }
        }
        live(progress.reset());
        return { ...idle, stopReason, usage, ...(error === undefined ? {} : { error }) };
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
                } else if (
                  entry.cancelling === entry.active &&
                  previous &&
                  !previous.cancel_requested
                ) {
                  // GateLog restores the active turn without its in-memory cancellation.
                  await runtime.cancel(name, entry.active, {});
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
              if (model && model !== entry.model) {
                try {
                  await resolveModel(model, entry);
                } catch (error) {
                  if (!(error instanceof ModelUnavailable)) throw error;
                  const id = next.report.request_id;
                  await runtime.finish(name, id, "failed", {
                    error: { code: "model_rejected", message: String(error) },
                  });
                  const failed = await runtime.turn(name, id);
                  if (failed?.last_seq == null) throw error;
                  stopped = await finish(session, failed.report);
                  return { rejected: true } as const;
                }
              }
              entry.error = undefined;
              entry.paused = undefined;
              entry.active = next.report.request_id;
              if (model) entry.model = model;
              await save(entry);
              update({ status: "working", live: state.live, queued: queued(turns) });
              wake = Deferred.makeUnsafe<void>();
              interrupted = Deferred.makeUnsafe<void>();
              timing?.start();
              const requestId = entry.active;
              inFlight = telemetry
                ? run(
                    Effect.promise(() => runtime.drive(requestId)).pipe(
                      Effect.withSpan("nanocode.drive"),
                    ),
                  )
                : runtime.drive(requestId);
              return { session, result: inFlight };
            }),
          );
          if (!step) return;
          if ("rejected" in step) {
            retries = 0;
            continue;
          }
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
              if (++retries > Retry.retries)
                throw new Error(
                  `Nanocode paused after ${Retry.retries} retries. Retry the request or interrupt it.`,
                );
              await run(
                interrupted.pipe(Deferred.await, Effect.timeoutOption(Retry.backoff(retries))),
              );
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
                const message = String(error);
                update({ ...idle, stopReason: "error", error: message });
                if (current && (waitUntil || !pool.closed)) {
                  current.error = message;
                  current.paused = true;
                  await save(current);
                }
                if (alarm) await run(alarm.cancel(name));
              }),
            );
          })
          .catch((error) => {
            if (!deleted) update({ ...idle, stopReason: "error", error: String(error) });
          });
        waitUntil?.(work);
      };
      const continueQueue = async (session: Session, stopped: SessionState) => {
        if ((await session.runtime.pending(name)).length) {
          if (alarm) await run(alarm.schedule(name, { every: "10 seconds", payload: name }));
          start();
        } else {
          if (alarm) await run(alarm.cancel(name));
          update(stopped);
        }
      };
      const send = (text: string, sent: Input = {}, delivery: "prompt" | "queue" | "steer") =>
        task(async () => {
          const id = sent.requestId ?? SecureRandom.uuidV4Unsafe();
          if (sent.model && !models.includes(sent.model))
            throw new ModelUnavailable({
              model: sent.model.modelName,
              detail: "Unregistered model " + sent.model.modelName,
            });
          const session = await open(sent.model);
          const { runtime, entry, inbox } = session;
          const existing = await runtime.turn(name, id);
          if (existing?.last_seq != null) {
            if (entry.active === id && !driving)
              await continueQueue(session, await finish(session, existing.report));
            return delivery === "prompt"
              ? Effect.succeed(reply(existing.report, await run(transcript(runtime, name, id))))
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
          const images = existing
            ? undefined
            : sent.images?.map(({ mediaType, data }) => {
                if (!/^image\/(png|jpeg|gif|webp)$/.test(mediaType))
                  throw new Error("Unsupported image type");
                return "data:" + mediaType + ";base64," + bytesToBase64(data);
              });
          if (alarm && !driving)
            await run(alarm.schedule(name, { every: "10 seconds", payload: name }));
          if (!existing) {
            await inbox.add(id, text, sent.model?.modelName, images);
            await submit(session, id, text, sent.model?.modelName, images);
          }
          if (entry.paused) {
            entry.paused = undefined;
            entry.error = undefined;
            await save(entry);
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
        if (!entry || entry.paused) return;
        if (!driving && !entry.active && !(await tables(entry.id).inbox.pending())) return;
        const { runtime } = await open();
        if (!driving && (entry.active || (await runtime.pending(name)).length)) start();
        return runtime;
      };
      const read = async (after?: number, limit = Number.MAX_SAFE_INTEGER, desc = false) => {
        const runtime = await resume();
        const entry = current;
        if (!entry) return [];
        const saved = entry.size ? await tables(entry.id).history.page(after, limit, desc) : [];
        if (!entry.active || (!desc && saved.length === limit)) return saved;
        const page = (reader: AgentRuntime.AgentRuntime) =>
          transcript(reader, name, entry.active, entry.size);
        const tail = runtime
          ? await run(page(runtime))
          : await run(
              openRuntime(
                {
                  scope: name,
                  session_id: entry.id,
                  provider: "claude",
                  ...entry.native,
                  endpoint: "https://read.invalid",
                  subscription: false,
                  code_mode: false,
                },
                {
                  dispatch: async () => {
                    throw new Error("Cannot dispatch while reading a paused session");
                  },
                },
              ).pipe(
                Effect.provideService(Storage, { ...storage, sql: tables(entry.id).host }),
                Effect.flatMap(page),
                Effect.scoped,
              ),
            );
        const recent = tail.filter(
          ({ seq }) => after === undefined || (desc ? seq < after : seq > after),
        );
        const items = desc ? recent.reverse().concat(saved) : saved.concat(recent);
        return items.slice(0, limit);
      };
      const stop = async () => {
        const entry = await identity();
        if (!entry?.active || (deleted && (!opened || opened.runtime.closed))) return;
        const session = await open();
        const { runtime, inbox } = session;
        const result = await runtime.cancel(name, entry.active, {});
        Deferred.doneUnsafe(wake, Effect.void);
        Deferred.doneUnsafe(interrupted, Effect.void);
        if (!driving && !deleted && result.turn?.last_seq != null) {
          await continueQueue(session, await finish(session, result.turn.report));
        } else if (result.dequeued) {
          await inbox.clear(entry.active);
          if (!driving && !deleted) {
            entry.active = undefined;
            entry.cancelling = undefined;
            entry.paused = undefined;
            entry.error = undefined;
            await save(entry);
            await continueQueue(session, { ...idle, stopReason: "cancelled" });
          }
        } else if (!deleted && result.turn?.cancel_requested && result.turn.last_seq == null) {
          entry.cancelling = entry.active;
          entry.paused = undefined;
          entry.error = undefined;
          await save(entry);
          if (driving) return;
          if (alarm) await run(alarm.schedule(name, { every: "10 seconds", payload: name }));
          start();
        }
      };
      const idleSession = async () => {
        const entry = await identity();
        if (!entry) throw new Error("Open the session first");
        if (inFlight || entry.active) return;
        const session = await open();
        if (!(await session.runtime.pending(name)).length) return session;
      };
      const requireIdle = async () => {
        const session = await idleSession();
        if (!session) throw new Error("Nanocode session is busy");
        return session;
      };
      const child = <A>(f: (runtime: AgentRuntime.AgentRuntime) => Promise<A>) =>
        task(async () => {
          if (!(await identity())) throw new Error("Open the session first");
          return f((await open()).runtime);
        });
      const subagents: Subagents = {
        agents: child((runtime) => runtime.subagents.agents()),
        agentsPage: (options = {}) =>
          child((runtime) =>
            runtime.subagents.agentsPage({ after: options.after, limit: options.limit ?? 100 }),
          ),
        events: () =>
          Effect.fail(failure("A local Nanocode runtime keeps no subagent events. Use a Split.")),
        sendUserMessage: (id, message, priority) =>
          child(async (runtime) => {
            const receipt = await runtime.subagents.sendUserMessage(id, { message, priority });
            // Closing an idle runtime would stop the turn this message started.
            if (!driving) await runtime.settle();
            return receipt;
          }),
        sideQuestion: (id, question) =>
          child((runtime) => runtime.subagents.sideQuestion(id, { question })),
        setBudget: (id, usd) => child((runtime) => runtime.subagents.setBudget(id, usd)),
        interrupt: (id) => child((runtime) => runtime.subagents.interrupt(id)),
        close: (id) => child((runtime) => runtime.subagents.close(id)),
      };
      return {
        subagents,
        snapshot: task(async () => {
          if (!(await identity())) return { snapshot: false } as const;
          const session = await idleSession();
          return session ? session.runtime.snapshot() : ({ busy: true } as const);
        }),
        compact: task(async () => {
          const session = await idleSession();
          if (!session) return { busy: true } as const;
          // Reusing the compacted WASM instance can trap on the next turn lookup.
          session.reusable = false;
          return session.runtime.compact();
        }),
        preconnect: task(async () => {
          const session = await requireIdle();
          if (!session.reusable || !session.runtime.reusable)
            throw new Error("This session cannot retain a model connection");
          await session.runtime.preconnect();
        }),
        sideQuestion: (question) =>
          task(async () => {
            if (!question.trim()) throw new Error("Expected a nonempty side question");
            return (await requireIdle()).runtime.sideQuestion({ question });
          }),
        settings: (settings) =>
          task(async () => {
            const session = await requireIdle();
            const { runtime, entry } = session;
            if (!entry.native) throw new Error("Nanocode settings require a native model");
            if (entry.size || entry.stopReason)
              throw new Error("Configure Nanocode settings before the first turn");
            const next = { ...entry.settings };
            if (settings.thinking !== undefined) next.thinking = settings.thinking;
            if (settings.service_tier !== undefined) next.service_tier = settings.service_tier;
            try {
              await runtime.settings(next);
              await save({ ...entry, settings: next });
              entry.settings = next;
            } catch (error) {
              session.reusable = false;
              throw error;
            }
          }),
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
                const before = revision;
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
                if (revision !== before) notify();
                return follow;
              }),
              (follow) => Effect.sync(() => void followers.delete(follow)),
            ),
          ),
        delete: task(async () => {
          const row = await identity();
          if (!row) {
            sessions.delete(name);
            return;
          }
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
