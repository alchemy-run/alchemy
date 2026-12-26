import { CodeModeConvention } from "@alchemy.run/ai/CodeMode";
import {
  HarnessError,
  makeHarness,
  type Engine,
  type ResumableEngineOptions,
  type Reply,
  type HistoryOptions,
  type EngineSession,
  type EngineSessionOptions,
  type SendOptions,
  type SessionState,
  type SessionEvent,
} from "@alchemy.run/ai/Harness";
import { identified } from "@alchemy.run/ai/Middleware";
import type { AnyModel, ModelService } from "@alchemy.run/ai/Model";
import { storedAs } from "@alchemy.run/ai/Process";
import { Sandboxes } from "@alchemy.run/ai/Sandbox";
import type { SessionLive, SessionEntry } from "@alchemy.run/ai/Session";
import { ThreadStateStore, threadStateStoreOf } from "@alchemy.run/ai/ThreadState";
import { isTool, isToolTag } from "@alchemy.run/ai/Tool";
import { makeCallback, type Callback } from "alchemy/Callback";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { bytesToBase64 } from "alchemy/Util/base64";
import { sha256 } from "alchemy/Util/sha256";
import { InstanceSetup } from "alchemy/Workers/InstanceSetup";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { type AgentRuntime, Contracts } from "nanocode-ts";
import { Transport } from "nanocode-ts/client";
import {
  AuthorizationError,
  ModelUnavailable,
  RecoveryError,
  UnsupportedAttachment,
} from "./Errors.ts";
import { itemOf, Progress, publishedProgress } from "./internal/history.ts";
import { hostTools, nativeTools, toolNameOn } from "./internal/hostTools.ts";
import { limitsOf, messagesStream } from "./internal/model.ts";
import { recoverCalls } from "./internal/recovery.ts";
import { refuseBlankId, unusableRequestId } from "./internal/requestId.ts";
import * as Retry from "./internal/retry.ts";
import { store, type Media, type Outcome } from "./internal/store.ts";
import { modelCall, timings, type SessionMetric, type Metric } from "./internal/telemetry.ts";
import { toolset } from "./internal/tools.ts";
import { Native, ToolSession } from "./Native.ts";
import { failure, open as openRuntime, sqlHost, Storage } from "./Runtime.ts";
import type { Subagents } from "./Subagents.ts";
import { record } from "./Telemetry.ts";

/**
 * A file sent with a message, shaped like an Effect AI `Prompt.FilePart`.
 * Images need a model with `images`, PDFs one with `pdfs`.
 */
export interface Attachment {
  readonly mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf";
  readonly data: Uint8Array;
  /** Names the file the model sees. */
  readonly fileName?: string;
}

type Input = SendOptions & { readonly attachments?: readonly Attachment[] };

export interface ManagedSession extends EngineSession {
  readonly threadState: NonNullable<EngineSession["threadState"]>;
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
  readonly state: NonNullable<EngineSession["state"]>;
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
  /**
   * Look up what an external call did by session_id and call_id after a crash. Return `undefined`
   * when its outcome is unknown, also while it may still be running.
   */
  readonly recover?: (
    name: string,
    signal: AbortSignal,
    context: Contracts.ToolCallContext,
  ) => Promise<unknown> | Effect.Effect<unknown, unknown, RuntimeContext>;
}

interface Session {
  runtime: AgentRuntime.AgentRuntime;
  dispose: Effect.Effect<void>;
  entry: Identity;
  inbox: ReturnType<ReturnType<typeof store>["tables"]>["inbox"];
  reusable: boolean;
  /** Called once another session's runtime took this one's place in the pool. */
  released: () => void;
  receipts: boolean;
  workspace: Workspace;
  /** Messages stored for the running turn, by request id, and whether it was given them. */
  steers: Map<string, { readonly text: string; given: boolean }>;
}

/** One session in memory, shared by everything that uses it at once. */
interface Held {
  readonly session: Omit<ManagedSession, "delete">;
  /** Delete the stored session, if there is one and `claim` accepts its id. */
  readonly remove: (
    claim: (id: string) => Effect.Effect<void, HarnessError>,
  ) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** The stored session's id, or nothing when there is none. */
  readonly id: Effect.Effect<string | undefined, HarnessError, RuntimeContext>;
  /** The id as this last saw it, without reading storage. */
  readonly lastId: () => string | undefined;
  /** Whether a turn, or a runtime kept warm, outlives the operation that started it. */
  readonly busy: () => boolean;
  users: number;
}

interface Pool {
  scope: Scope.Scope;
  idle?: Session;
  closed: boolean;
}

const attempt = <A>(call: () => PromiseLike<A>) => Effect.tryPromise({ try: call, catch: failure });
const refuse = (message: string) => Effect.fail(failure(new Error(message)));

const images = /^image\/(png|jpeg|gif|webp)$/;
// The media Nanocode takes in one prompt, and the largest document its Claude driver takes.
const promptBytes = 20 * 1024 * 1024;
const claudeDocumentBytes = 10 * 1024 * 1024;
const pdfHeader = new TextEncoder().encode("%PDF-");
type Workspace = Effect.Success<ReturnType<typeof toolset>>["workspace"];

/**
 * The prompt and media that carry `attachments` to `model`. A PDF goes to the
 * model whole. One that is too large, or for a model that takes no files, is
 * written to the session's workspace and named in the prompt, for the model's
 * read tool. Each turn has its own directory, so an equal file name never
 * replaces a document that a queued or finished turn refers to. `write` stores
 * those PDFs, once the message is known to fit.
 */
const attach = Effect.fnUntraced(function* (
  id: string,
  text: string,
  attachments: readonly Attachment[],
  name: string,
  model: ModelService,
  workspace: Workspace,
) {
  const media: Media = { images: [], files: [] };
  const uploads: Transport.Attachment[] = [];
  const writes: (readonly [path: string, data: Uint8Array])[] = [];
  const native = model.options instanceof Native ? model.options.identity : undefined;
  const wire = native && Contracts.wireProvider(native.provider, native.model);
  // The pinned Nanocode replaces a file in a Codex prompt with a notice (its `codex_input_file`).
  const documentBytes =
    wire === "codex" ? 0 : wire === "claude" ? claudeDocumentBytes : promptBytes;
  // Only a PDF has another way to the model, so images take their room first.
  let room = promptBytes;
  for (const { mediaType, data } of attachments)
    if (images.test(mediaType)) room -= data.byteLength;
  const taken = new Set<string>();
  for (const { mediaType, data, fileName } of attachments) {
    const unsupported = (detail: string) =>
      new UnsupportedAttachment({ mediaType, model: name, detail });
    const pdf = mediaType === "application/pdf";
    if (!pdf && !images.test(mediaType))
      return yield* unsupported("Unsupported attachment type " + mediaType);
    if (!(pdf ? model.options.pdfs : model.options.images))
      return yield* unsupported(`Model ${name} does not accept ${pdf ? "PDFs" : "images"}`);
    // Nanocode accepts any bytes here, and then cannot open the session again.
    if (pdf && !pdfHeader.every((byte, at) => data[at] === byte))
      return yield* unsupported("The attachment is not a PDF");
    if (room < 0) return yield* unsupported("A message carries at most 20 MiB of images");
    const url = () => "data:" + mediaType + ";base64," + bytesToBase64(data);
    if (!pdf) {
      media.images.push(url());
      continue;
    }
    const safe =
      (fileName ?? "")
        .replace(/^.*\//, "")
        .replace(/[^\w.-]+/g, "_")
        .replace(/^[._-]+/, "")
        .slice(-200) || "attachment.pdf";
    if (data.byteLength <= Math.min(documentBytes, room)) {
      room -= data.byteLength;
      media.files.push({ file_data: url(), filename: safe });
      continue;
    }
    if (!workspace)
      return yield* unsupported(
        `Nanocode cannot send model ${name} this PDF without a workspace to read it from`,
      );
    let file = safe;
    for (let n = 2; taken.has(file); n++) file = n + "-" + safe;
    taken.add(file);
    const turn = (yield* sha256(id)).slice(0, 16);
    const path = workspace.root.replace(/\/$/, "") + "/uploads/" + turn + "/" + file;
    writes.push([path, data]);
    uploads.push({ name: file, path, type: mediaType, size: data.byteLength });
  }
  return {
    prompt: Transport.prompt(text, { attachments: uploads }),
    media,
    write: Effect.forEach(
      writes,
      ([path, data]) => attempt(() => workspace!.host.writeBytes(path, data, false)),
      { discard: true },
    ).pipe(
      Effect.tapError(() =>
        Effect.forEach(writes, ([path]) =>
          Effect.ignore(attempt(() => workspace!.host.remove(path))),
        ),
      ),
    ),
  };
});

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

/**
 * Run AI.Process sessions on Nanocode with options: prices, metrics, and
 * recovery of uncertain writes. `HarnessLive` is this Layer without any.
 *
 * ### Configuring the harness
 * **Example:** Report what a session costs
 * ```ts
 * const Live = Nanocode.harness({
 *   pricing: { smart: { input: 3, cached: 0.3, output: 15 } },
 *   telemetry: true,
 * }).pipe(Layer.provide(SqliteStorage("agents.db")));
 * ```
 *
 * @layer
 * @provides AI.Harness
 * @provides AI.CodeModeConvention
 */
export const harness = (options: HarnessOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Closed after the finalizer below, so no drain reopens a session on a closing host.
      const pool: Pool = { scope: yield* Scope.fork(yield* Effect.scope), closed: false };
      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          pool.closed = true;
          const idle = pool.idle;
          pool.idle = undefined;
          return idle?.dispose ?? Effect.void;
        }),
      );
      return makeHarness<Storage>("nanocode", (engine) => makeEngine(engine, options, pool));
    }),
  ).pipe(Layer.merge(Layer.succeed(CodeModeConvention, { kind: "native", engine: "nanocode" })));

async function denyCellFetch(): Promise<Response> {
  throw new Error("Cell fetch disabled");
}

function makeEngine(
  { models, grants, identified: identifiedOn, resume: restore }: ResumableEngineOptions,
  { recover, onMetric, pricing, telemetry, fetch = denyCellFetch }: HarnessOptions,
  pool: Pool,
) {
  return Effect.gen(function* () {
    const shared = yield* Storage;
    const { waitUntil, prefix, harness } = shared;
    const sql = yield* harness ? Effect.promise(harness) : sqlHost(shared);
    if (!harness && !sql.sole_writer)
      return yield* Effect.die("Nanocode.HarnessLive requires exclusive database ownership");
    // A session's id is a UUID, so its log needs no prefix of the storage's own.
    const storage = { ...shared, sql, prefix: undefined };
    const { tables, values, create, forget: forgetStored } = store(sql, prefix);
    const context = yield* Effect.context<RuntimeContext>();
    const run = Effect.runPromiseWith(context);
    const emitMetric = telemetry ? Effect.runSyncWith(context) : undefined;
    const metered = emitMetric ?? onMetric;
    const sandboxes = Option.getOrUndefined(yield* Effect.serviceOption(Sandboxes));
    /** The sessions something uses now. The rest are read from storage when they are next used. */
    const sessions = new Map<string, Held>();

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
              if (session?.state) yield* session.state;
              // The session was deleted while this ran.
              else if (!session && alarm) yield* alarm.cancel(name);
            }, Effect.orDie),
          ).pipe(Effect.provide(callbacks));
        }),
      );
    }

    /** Drop a session from memory once nothing uses it. */
    const settle = (name: string) => {
      const held = sessions.get(name);
      if (held && held.users === 0 && !held.busy()) sessions.delete(name);
    };

    function make(name: string, options: EngineSessionOptions): Held {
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
      let inFlight: Fiber.Fiber<unknown> | undefined;
      const waiters = new Map<string, Deferred.Deferred<Reply, HarnessError>>();

      let deleted = false;
      const followers = new Map<
        (event: SessionEvent) => void,
        Queue.Enqueue<SessionEvent, HarnessError>
      >();
      const emit = (event: SessionEvent) => {
        for (const listener of followers.keys()) listener(event);
      };
      const unfollow = (reason = "Session was deleted") => {
        for (const queue of followers.values())
          Queue.failCauseUnsafe(queue, Cause.fail(failure(reason)));
      };
      const forget = (reason?: string) => {
        sessions.delete(name);
        unfollow(reason);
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
            timing && ((tool, durationMs) => timing.tool(tool, durationMs)),
          );
          if (next) live(next);
        }
      };
      const lock = Semaphore.makeUnsafe(1);
      const closeIdle = Effect.suspend(() => {
        if (driving || !opened) return Effect.void;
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
          if (!previous) return Effect.void;
          return Effect.andThen(previous.dispose, Effect.sync(previous.released));
        }
        return session.dispose;
      });
      // An operation runs on a fiber of its own while its caller holds the lock and
      // cannot be interrupted, so the caller's interruption never stops an SDK step halfway.
      const task = <A, E>(body: Effect.Effect<A, E, RuntimeContext>) =>
        Effect.suspend((): Effect.Effect<A, E | HarnessError, RuntimeContext> =>
          deleted
            ? refuse("Session was deleted")
            : body.pipe(
                Effect.exit,
                Effect.flatMap((exit) => {
                  // What failed can have changed the store and not the runtime, or the other
                  // way round. The next use opens one from the store.
                  if (Exit.isFailure(exit) && opened) opened.reusable = false;
                  return Effect.andThen(closeIdle, exit);
                }),
              ),
        ).pipe(
          Effect.catchDefect((defect) => Effect.fail(defect)),
          Effect.mapError((error) => (error instanceof HarnessError ? error : failure(error))),
          Effect.provide(context),
          Effect.forkDetach({ startImmediately: true }),
          Effect.flatMap(Fiber.join),
          lock.withPermits(1),
          Effect.uninterruptible,
        );
      const save = (entry: Identity) => values.put(key, JSON.stringify(entry));
      const identity = Effect.gen(function* () {
        if (!current) {
          const raw = yield* values.get(key);
          if (raw) {
            current = JSON.parse(raw) as Identity;
            const { error, usage } = current;
            if (error) state = { ...idle, stopReason: "error", usage, error };
            else if (current.stopReason) state = { ...idle, stopReason: current.stopReason, usage };
          }
        }
        return current;
      });
      const findModel = Effect.fnUntraced(function* (name: string) {
        const model = options.findModel
          ? options.findModel(name)
          : models.find((m) => m.modelName === name);
        if (!model)
          return yield* new ModelUnavailable({
            model: name,
            detail: "Model is not registered: " + name,
          });
        return yield* model;
      });
      const submit = Effect.fnUntraced(function* (
        { runtime, inbox }: Session,
        id: string,
        text: string,
        model?: string,
        media?: Media,
      ) {
        const result = yield* attempt(() =>
          runtime.submit(name, {
            request_id: id,
            prompt: text,
            ...media,
            metadata: { text, model },
          }),
        );
        if (result.submitted === "too_large" || result.submitted === "conflict") {
          yield* attempt(() => inbox.clear(id));
          return yield* refuse(result.submitted);
        }
      });
      // The SDK keeps a steer in memory until the turn writes its log, so it is stored first.
      const give = Effect.fnUntraced(function* (
        { runtime, steers }: Session,
        id: string,
        active: string,
      ) {
        const steer = steers.get(id);
        if (!steer || steer.given) return;
        steer.given = yield* attempt(() => runtime.steer(id, steer.text, active)).pipe(
          Effect.orElseSucceed(() => false),
        );
      });
      const resolveModel = Effect.fnUntraced(function* (name: string, entry?: Identity) {
        const model = yield* findModel(name);
        const native = model.options instanceof Native ? model.options : undefined;
        if (
          entry &&
          ((entry.native && entry.model !== name) ||
            entry.native?.provider !== native?.identity.provider ||
            entry.native?.model !== native?.identity.model)
        )
          return yield* new ModelUnavailable({
            model: name,
            detail: "Choose a new session key to change the Nanocode backend or native model",
          });
        return { model, native };
      });
      const ensureIdentity = Effect.fnUntraced(function* (model?: AnyModel, as?: string) {
        const existing = yield* identity;
        if (existing) return existing;
        const selected = (model ?? options.model).modelName;
        const entry: Identity = {
          id: Contracts.sessionUuid(),
          model: selected,
          size: 0,
          native: (yield* resolveModel(selected)).native?.identity,
        };
        yield* create(name, JSON.stringify(entry), as);
        current = entry;
        return entry;
      });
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
        // The SDK publishes from inside a host call, so the read waits for the next microtask.
        queueMicrotask(() => {
          void run(
            Effect.gen(function* () {
              pendingRead = false;
              if (
                !followers.size ||
                opened !== session ||
                session.runtime.closed ||
                session.entry.active !== id
              )
                return;
              const { size } = session.entry;
              const entries = yield* transcript(
                session.runtime,
                name,
                size === undefined ? undefined : id,
                size,
              );
              for (const item of entries) emit({ type: "item", ...item });
            }).pipe(
              task,
              Effect.catchCause(() =>
                Effect.sync(() => {
                  pendingRead = false;
                }),
              ),
            ),
          );
        });
      };
      const connect = Effect.fnUntraced(function* (
        entry: Identity,
        scope: Scope.Closeable,
        dispose: Session["dispose"],
      ) {
        const { model, native } = yield* resolveModel(entry.model, entry);
        const { host, inbox, calls } = tables(entry.id);
        const acting = yield* storedAs(values, name);
        // They may be needed only since a deploy after the session was started.
        if ((model.needsAs && !identified(acting)) || !identifiedOn(name, acting, entry.model))
          return yield* new AuthorizationError({
            message:
              "This session needs to act as someone and was started without all of it. Delete it and start it with `as`.",
          });
        const { specs, tools, codeMode, workspace } = yield* toolset(
          options.tools,
          name,
          "nc-" + entry.id,
          sandboxes,
          grants,
          native?.config.workspace,
          entry.cwd,
        ).pipe(
          Scope.provide(scope),
          Effect.provideService(ThreadStateStore, threadStateStoreOf(values, entry.id)),
          Effect.provideService(ToolSession, { name, id: entry.id, acting }),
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
          return run(
            Effect.gen(function* () {
              // The SDK is told of a malformed body by the parser's own error.
              const body = (yield* Effect.promise(() =>
                new Response(
                  request.body instanceof Uint8Array ? request.body.slice() : request.body,
                ).json(),
              )) as Parameters<typeof messagesStream>[2];
              const selected = yield* findModel(entry.model);
              return yield* messagesStream(selected, acting, body, signal);
            }),
            { signal },
          );
        };
        const limits = limitsOf(model.options);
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
            max_tokens: limits.maxTokens,
            auto_compact_window_tokens: limits.contextWindow,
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
        // Pi and Antigravity read only the configuration's instructions, after their own prompt.
        // On the others those replace the backend's prompt, and the runtime's are added to it.
        const configured = config.provider === "pi" || config.provider === "antigravity";
        if (configured && options.instructions) config.instructions = options.instructions;
        const orchestration =
          config.provider === "codex" ? config.codex_orchestration : config.claude_orchestration;
        if (codeMode && (config.code_mode === false || orchestration === "direct"))
          return yield* refuse("AI.CodeMode requires Nanocode Code Mode orchestration");
        if (codeMode) config.code_mode = true;
        const uncertain = new Set<string>();
        const lookupReceipt: typeof tools.recover = recover
          ? async (name, signal, context) => {
              const event = { type: "recovery" as const, name, callId: context.call_id };
              try {
                const lookup = recover(name, signal, context);
                const found = await (Effect.isEffect(lookup) ? run(lookup, { signal }) : lookup);
                // The SDK would wait for a delivery of a running call, and a session has none.
                const result = found === Contracts.running ? undefined : found;
                metric({ ...event, outcome: result === undefined ? "unknown" : "confirmed" });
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
          ? yield* attempt(() =>
              recoverCalls(
                calls,
                receipts,
                tools,
                specs,
                () => entry.active,
                uncertain,
                dispatch,
                // recoverCalls rethrows into the SDK's dispatch, which reports the log's own error.
                () =>
                  transcript(runtime, name).pipe(
                    Effect.mapError((error) => error.cause),
                    run,
                  ),
              ),
            )
          : { tools: { ...tools, recover: lookupReceipt }, dispatch };
        const runtime: AgentRuntime.AgentRuntime = yield* openRuntime(
          config,
          {
            instructions: configured ? undefined : options.instructions,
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
        ).pipe(Effect.provideService(Storage, { ...storage, sql: host }), Scope.provide(scope));
        const session: Session = {
          runtime,
          dispose,
          inbox,
          entry,
          receipts: !!receipts,
          workspace,
          steers: new Map(),
          released: () => settle(name),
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
            for (const { item } of yield* transcript(runtime, name, entry.active))
              if (item.type === "tool" && item.isError) uncertain.add(item.callId);
          }
        }
        for (const row of yield* attempt(() => inbox.list())) {
          const turn = yield* attempt(() => runtime.turn(name, row.id));
          if (turn?.last_seq != null && row.id !== entry.active)
            yield* attempt(() => inbox.clear(row.id));
          else if (!turn && row.steer !== undefined && row.steer === entry.active)
            session.steers.set(row.id, {
              text: row.text,
              given: yield* attempt(() => runtime.steered(row.id, row.text)),
            });
          else if (!turn) {
            const media = yield* attempt(() => inbox.media(row.id));
            yield* submit(session, row.id, row.text, row.model, media);
          }
        }
        return session;
      });
      const open = Effect.fnUntraced(function* (model?: AnyModel) {
        if (!waitUntil && pool.closed) return yield* refuse("Nanocode harness is closed");
        if (opened && !opened.runtime.closed) return opened;
        if (opened) {
          yield* opened.dispose;
          opened = undefined;
        }
        const entry = yield* ensureIdentity(model);
        if (pool.idle?.entry === entry) {
          const idle = pool.idle;
          pool.idle = undefined;
          if (!idle.runtime.closed) {
            opened = idle;
            return idle;
          }
          yield* idle.dispose;
        }
        // A Durable Object outlives its setup layer. Its drain closes the scope under waitUntil.
        const scope = waitUntil ? Scope.makeUnsafe() : Scope.forkUnsafe(pool.scope);
        const dispose = Scope.close(scope, Exit.void);
        const session = yield* connect(entry, scope, dispose).pipe(Effect.tapCause(() => dispose));
        opened = session;
        return session;
      });
      const queued = (turns: Contracts.TurnView[]) =>
        turns
          .filter((t) => t.report.request_id !== current?.active)
          .map((t) => ({
            id: t.report.request_id,
            text: String((t.metadata as { text: string }).text),
            delivery: "queue" as const,
          }));
      /** The last message answers the turn, as in the SDK. Those before it came with tool calls. */
      const reply = (
        report: Outcome,
        entries: readonly SessionEntry[],
      ): Effect.Effect<Reply, HarnessError> => {
        if (report.status !== "completed")
          return refuse(JSON.stringify(report.error ?? report.status));
        const answer = entries.findLast(
          ({ item }) => item.type === "assistant" && !item.toolCalls.length,
        )?.item;
        return Effect.succeed({ text: answer?.type === "assistant" ? answer.text : "" });
      };
      const rejectAll = (error: unknown) => {
        const failed = Effect.fail(failure(error));
        for (const waiter of waiters.values()) Deferred.doneUnsafe(waiter, failed);
        waiters.clear();
      };
      const finish = Effect.fnUntraced(function* (session: Session, report: Contracts.TurnReport) {
        const { runtime, entry, receipts, steers } = session;
        const calls: Extract<Metric, { type: "model" }>[] = [];
        const entries = yield* transcript(runtime, name, report.request_id, entry.size, (event) => {
          if (event.request_id !== report.request_id) return;
          const call = modelCall(event, pricing?.[entry.model]);
          if (call) calls.push(call);
        });
        const size = entry.size + entries.length;
        const { history } = tables(entry.id);
        const error =
          report.status === "completed" || report.status === "cancelled"
            ? undefined
            : JSON.stringify(report.error ?? report.status);
        const last = calls.at(-1);
        const used = last && last.inputTokens + last.outputTokens;
        const model = models.find((m) => m.modelName === entry.model);
        const selected = model && context.pipe(Context.getOption(model), Option.getOrUndefined);
        const usage = used
          ? { used, size: limitsOf(selected?.options ?? {}).contextWindow }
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
        const read = new Set<string>();
        for (const [id, { text }] of steers)
          if (yield* attempt(() => runtime.steered(id, text))) read.add(id);
        yield* attempt(() =>
          history.commit(
            entries,
            key,
            JSON.stringify({ ...entry, ...checkpoint }),
            entry.size,
            report,
            receipts,
            [...read],
          ),
        ).pipe(
          // A lost reply doesn't say whether the checkpoint is stored, so ask the store.
          Effect.catch((failed) =>
            attempt(() => history.turn(report.request_id)).pipe(
              Effect.tapError(() =>
                Effect.suspend(() => {
                  // Still unknown: this copy may be outdated, so nothing may save it.
                  current = undefined;
                  opened = undefined;
                  return session.dispose;
                }),
              ),
              Effect.flatMap((stored) => (stored ? Effect.void : Effect.fail(failed))),
            ),
          ),
        );
        for (const call of calls) metric(call);
        timing?.finish(report.status, runtime.memoryBytes);
        Object.assign(entry, checkpoint);
        for (const item of entries) emit({ type: "item", ...item });
        for (const id of [report.request_id, ...read]) {
          const waiter = waiters.get(id);
          if (!waiter) continue;
          waiters.delete(id);
          Deferred.doneUnsafe(waiter, reply(report, entries));
        }
        live(progress.reset());
        // The turn ended before it read these, so each is a turn of its own.
        for (const [id, { text }] of steers) {
          steers.delete(id);
          if (!read.has(id)) yield* submit(session, id, text);
        }
        return { ...idle, stopReason, usage, ...(error === undefined ? {} : { error }) };
      });
      /** What was streamed of the turn is no longer on its way. */
      const halt = (error: string) => {
        live(progress.reset());
        update({ ...idle, stopReason: "error", error });
      };
      const pause = (error: unknown) =>
        Effect.suspend(() =>
          deleted
            ? Effect.void
            : Effect.gen(function* () {
                driving = false;
                inFlight = undefined;
                const message = String(error);
                // A caller hears of the failure once it is stored, or can't be.
                yield* Effect.gen(function* () {
                  if (!current || (!waitUntil && pool.closed)) return;
                  current.error = message;
                  current.paused = true;
                  yield* save(current);
                }).pipe(Effect.ensuring(Effect.sync(() => rejectAll(error))));
                halt(message);
                if (alarm) yield* alarm.cancel(name);
              }).pipe(task),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (!deleted) halt(String(Cause.squash(cause)));
            }),
          ),
        );
      const drain = Effect.gen(function* () {
        let stopped: SessionState = idle;
        let retries = 0;
        while (!deleted) {
          const step = yield* task(
            Effect.gen(function* () {
              const session = yield* open();
              const { runtime, entry } = session;
              const active = entry.active;
              if (active) {
                const previous = yield* attempt(() => runtime.turn(name, active));
                if (previous?.last_seq != null) {
                  stopped = yield* finish(session, previous.report);
                  retries = 0;
                } else if (
                  entry.cancelling === entry.active &&
                  previous &&
                  !previous.cancel_requested
                ) {
                  // GateLog restores the active turn without its in-memory cancellation.
                  yield* attempt(() => runtime.cancel(name, active, {}));
                }
              }
              const turns = yield* attempt(() => runtime.pending(name));
              const next = turns[0];
              if (!next) {
                if (alarm) yield* alarm.cancel(name);
                driving = false;
                rejectAll(new Error("Nanocode turn was withdrawn"));
                update(stopped);
                return;
              }
              const { model } = next.metadata as { model?: string };
              if (model && model !== entry.model) {
                const rejected = yield* resolveModel(model, entry).pipe(
                  Effect.as(undefined),
                  Effect.catchTag("ModelUnavailable", (error) => Effect.succeed(error)),
                );
                if (rejected) {
                  const id = next.report.request_id;
                  yield* attempt(() =>
                    runtime.finish(name, id, "failed", {
                      error: { code: "model_rejected", message: rejected.message },
                    }),
                  );
                  const failed = yield* attempt(() => runtime.turn(name, id));
                  if (failed?.last_seq == null) return yield* rejected;
                  stopped = yield* finish(session, failed.report);
                  return { reopen: true } as const;
                }
                // A runtime takes its model's limits when it opens. The inbox still has the turn.
                entry.model = model;
                yield* save(entry);
                opened = undefined;
                yield* session.dispose;
                return { reopen: true } as const;
              }
              entry.error = undefined;
              entry.paused = undefined;
              entry.active = next.report.request_id;
              yield* save(entry);
              update({ status: "working", live: state.live, queued: queued(turns) });
              wake = Deferred.makeUnsafe<void>();
              interrupted = Deferred.makeUnsafe<void>();
              timing?.start();
              const requestId = entry.active;
              // The SDK disposes a runtime whose drive rejects. The turn goes on in one opened anew.
              const drive: Effect.Effect<Contracts.Driven & { cause?: unknown }> =
                Effect.tryPromise(() => runtime.drive(requestId)).pipe(
                  Effect.catch(({ cause }) => Effect.succeed({ retry: true, cause })),
                );
              // The drive starts under the lock and is awaited after the lock is released.
              const driven = yield* Effect.forkDetach(
                telemetry ? Effect.withSpan(drive, "nanocode.drive") : drive,
                { startImmediately: true },
              );
              inFlight = driven;
              for (const id of session.steers.keys()) yield* give(session, id, requestId);
              return { session, driven };
            }),
          );
          if (!step) return;
          if ("reopen" in step) {
            retries = 0;
            continue;
          }
          const result = yield* Fiber.join(step.driven);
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
                return yield* pause(
                  result.cause ??
                    new Error(
                      `Nanocode paused after ${Retry.retries} retries. Retry the request or interrupt it.`,
                    ),
                );
              yield* interrupted.pipe(Deferred.await, Effect.timeoutOption(Retry.backoff(retries)));
            } else {
              retries = 0;
              if (result.waiting || result.idle)
                yield* wake.pipe(Deferred.await, Effect.timeoutOption("500 millis"));
            }
            continue;
          }
          retries = 0;
          const { report } = result.finished;
          stopped = yield* task(finish(step.session, report));
        }
      });
      const start = () => {
        if (driving) return;
        driving = true;
        update({ status: "working", queued: [] });
        // The drain outlives the request that started it, so it runs on a fiber of its own.
        const work = run(
          drain.pipe(
            Effect.catchCause((cause) => cause.pipe(Cause.squash, pause)),
            Effect.ensuring(Effect.sync(() => settle(name))),
          ),
        );
        waitUntil?.(work);
      };
      const continueQueue = Effect.fnUntraced(function* (session: Session, stopped: SessionState) {
        if ((yield* attempt(() => session.runtime.pending(name))).length) {
          if (alarm) yield* alarm.schedule(name, { every: "10 seconds", payload: name });
          start();
        } else {
          if (alarm) yield* alarm.cancel(name);
          update(stopped);
        }
      });
      const send = (text: string, sent: Input = {}, delivery: "prompt" | "queue" | "steer") =>
        task(
          Effect.gen(function* () {
            yield* refuseBlankId(sent.requestId);
            const id = sent.requestId ?? SecureRandom.uuidV4Unsafe();
            if (sent.model && !models.includes(sent.model))
              return yield* new ModelUnavailable({
                model: sent.model.modelName,
                detail: "Unregistered model " + sent.model.modelName,
              });
            // A finished request needs no runtime, which would connect to MCP servers and a sandbox.
            const stored = yield* identity;
            const saved = stored && (yield* attempt(() => tables(stored.id).history.turn(id)));
            if (saved)
              return delivery === "prompt" ? reply(saved.outcome, saved.entries) : accepted;
            const session = yield* open(sent.model);
            const { runtime, entry, inbox } = session;
            const existing = yield* attempt(() => runtime.turn(name, id));
            if (existing?.last_seq != null) {
              if (entry.active === id && !driving)
                yield* continueQueue(session, yield* finish(session, existing.report));
              return delivery === "prompt"
                ? Effect.succeed(
                    yield* reply(existing.report, yield* transcript(runtime, name, id)),
                  )
                : accepted;
            }
            // The running turn is to read it, and answers it.
            const steering = !existing && session.steers.has(id);
            const known = existing || steering;
            if (!known) {
              // Nanocode keeps some IDs for turns of its own. The provider can't have changed here.
              const provider = entry.native?.provider ?? "claude";
              if (yield* attempt(() => runtime.admit(id, provider, provider)))
                return yield* unusableRequestId(id);
              if (sent.model) yield* resolveModel(sent.model.modelName, entry);
              if (delivery === "steer") {
                if (yield* attempt(() => runtime.steered(id, text))) return accepted;
                const active = driving && entry.active;
                if (active && inbox.fits(id, text, undefined, active)) {
                  yield* attempt(() => inbox.add(id, text, { steer: active }));
                  const steer = { text, given: false };
                  session.steers.set(id, steer);
                  yield* give(session, id, active);
                  if (steer.given) return accepted;
                  session.steers.delete(id);
                }
              }
            }
            const turnModel = sent.model?.modelName ?? entry.model;
            const { prompt, media, write } =
              known || !sent.attachments?.length
                ? { prompt: text, media: undefined, write: Effect.void }
                : yield* attach(
                    id,
                    text,
                    sent.attachments,
                    turnModel,
                    yield* findModel(turnModel),
                    session.workspace,
                  );
            // A PDF in the workspace adds its path to the prompt.
            if (
              !known &&
              sent.attachments?.length &&
              !inbox.fits(id, prompt, sent.model?.modelName)
            )
              return yield* new UnsupportedAttachment({
                mediaType: sent.attachments[0]!.mediaType,
                model: turnModel,
                detail: "This message is too large for the session's storage. Shorten it",
              });
            yield* write;
            if (alarm && !driving)
              yield* alarm.schedule(name, { every: "10 seconds", payload: name });
            if (!known) {
              yield* attempt(() => inbox.add(id, prompt, { model: sent.model?.modelName, media }));
              yield* submit(session, id, prompt, sent.model?.modelName, media);
            }
            if (entry.paused) {
              entry.paused = undefined;
              entry.error = undefined;
              yield* save(entry);
            }
            if (driving)
              update({ ...state, queued: queued(yield* attempt(() => runtime.pending(name))) });
            start();
            if (delivery !== "prompt") return accepted;
            const waiter = waiters.get(id) ?? Deferred.makeUnsafe<Reply, HarnessError>();
            waiters.set(id, waiter);
            return Deferred.await(waiter);
          }),
        );
      const resume = Effect.gen(function* () {
        const entry = yield* identity;
        if (!entry || entry.paused) return;
        if (!driving && !entry.active && !(yield* attempt(() => tables(entry.id).inbox.pending())))
          return;
        const { runtime } = yield* open();
        if (!driving && (entry.active || (yield* attempt(() => runtime.pending(name))).length))
          start();
        return runtime;
      });
      const read = Effect.fnUntraced(function* (
        after?: number,
        limit = Number.MAX_SAFE_INTEGER,
        desc = false,
      ) {
        const runtime = yield* resume;
        const entry = current;
        if (!entry) return [];
        const saved = entry.size
          ? yield* attempt(() => tables(entry.id).history.page(after, limit, desc))
          : [];
        if (!entry.active || (!desc && saved.length === limit)) return saved;
        const page = (reader: AgentRuntime.AgentRuntime) =>
          transcript(reader, name, entry.active, entry.size);
        const tail = runtime
          ? yield* page(runtime)
          : yield* openRuntime(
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
            );
        const recent = tail.filter(
          ({ seq }) => after === undefined || (desc ? seq < after : seq > after),
        );
        const items = desc ? recent.reverse().concat(saved) : saved.concat(recent);
        return items.slice(0, limit);
      });
      const stop = Effect.gen(function* () {
        const entry = yield* identity;
        const active = entry?.active;
        if (!entry || !active || (deleted && (!opened || opened.runtime.closed))) return;
        const session = yield* open();
        const { runtime, inbox } = session;
        const result = yield* attempt(() => runtime.cancel(name, active, {}));
        Deferred.doneUnsafe(wake, Effect.void);
        Deferred.doneUnsafe(interrupted, Effect.void);
        if (!driving && !deleted && result.turn?.last_seq != null) {
          yield* continueQueue(session, yield* finish(session, result.turn.report));
        } else if (result.dequeued) {
          yield* attempt(() => inbox.clear(active));
          if (!driving && !deleted) {
            entry.active = undefined;
            entry.cancelling = undefined;
            entry.paused = undefined;
            entry.error = undefined;
            yield* save(entry);
            yield* continueQueue(session, { ...idle, stopReason: "cancelled" });
          }
        } else if (!deleted && result.turn?.cancel_requested && result.turn.last_seq == null) {
          entry.cancelling = entry.active;
          entry.paused = undefined;
          entry.error = undefined;
          yield* save(entry);
          if (driving) return;
          if (alarm) yield* alarm.schedule(name, { every: "10 seconds", payload: name });
          start();
        }
      });
      const idleSession = Effect.gen(function* () {
        const entry = yield* identity;
        if (!entry) return yield* refuse("Open the session first");
        if (inFlight || entry.active) return;
        const session = yield* open();
        if (!(yield* attempt(() => session.runtime.pending(name))).length) return session;
      });
      const requireIdle = Effect.flatMap(idleSession, (session) =>
        session ? Effect.succeed(session) : refuse("Nanocode session is busy"),
      );
      const child = <A>(
        f: (runtime: AgentRuntime.AgentRuntime) => Effect.Effect<A, HarnessError, RuntimeContext>,
      ) =>
        task(
          Effect.gen(function* () {
            if (!(yield* identity)) return yield* refuse("Open the session first");
            const { runtime } = yield* open();
            return yield* f(runtime);
          }),
        );
      const subagents: Subagents = {
        agents: child((runtime) => attempt(() => runtime.subagents.agents())),
        agentsPage: (options = {}) =>
          child((runtime) =>
            attempt(() =>
              runtime.subagents.agentsPage({ after: options.after, limit: options.limit ?? 100 }),
            ),
          ),
        events: () =>
          Effect.fail(failure("A local Nanocode runtime keeps no subagent events. Use a Split.")),
        sendUserMessage: (id, message, priority) =>
          child(
            Effect.fnUntraced(function* (runtime) {
              const receipt = yield* attempt(() =>
                runtime.subagents.sendUserMessage(id, { message, priority }),
              );
              // Closing an idle runtime would stop the turn this message started.
              if (!driving) yield* attempt(() => runtime.settle());
              return receipt;
            }),
          ),
        sideQuestion: (id, question) =>
          child((runtime) => attempt(() => runtime.subagents.sideQuestion(id, { question }))),
        setBudget: (id, usd) =>
          child((runtime) => attempt(() => runtime.subagents.setBudget(id, usd))),
        interrupt: (id) => child((runtime) => attempt(() => runtime.subagents.interrupt(id))),
        close: (id) => child((runtime) => attempt(() => runtime.subagents.close(id))),
      };
      const session: Held["session"] = {
        subagents,
        snapshot: task(
          Effect.gen(function* () {
            if (!(yield* identity)) return { snapshot: false } as const;
            const session = yield* idleSession;
            return session
              ? yield* attempt(() => session.runtime.snapshot())
              : ({ busy: true } as const);
          }),
        ),
        compact: task(
          Effect.gen(function* () {
            const session = yield* idleSession;
            if (!session) return { busy: true } as const;
            // Reusing the compacted WASM instance can trap on the next turn lookup.
            session.reusable = false;
            return yield* attempt(() => session.runtime.compact());
          }),
        ),
        preconnect: task(
          Effect.gen(function* () {
            const session = yield* requireIdle;
            if (!session.reusable || !session.runtime.reusable)
              return yield* refuse("This session cannot retain a model connection");
            yield* attempt(() => session.runtime.preconnect());
          }),
        ),
        sideQuestion: (question) =>
          task(
            Effect.gen(function* () {
              if (!question.trim()) return yield* refuse("Expected a nonempty side question");
              const { runtime } = yield* requireIdle;
              return yield* attempt(() => runtime.sideQuestion({ question }));
            }),
          ),
        settings: (settings) =>
          task(
            Effect.gen(function* () {
              const { runtime, entry } = yield* requireIdle;
              if (!entry.native) return yield* refuse("Nanocode settings require a native model");
              if (entry.size || entry.stopReason)
                return yield* refuse("Configure Nanocode settings before the first turn");
              const next = { ...entry.settings };
              if (settings.thinking !== undefined) next.thinking = settings.thinking;
              if (settings.service_tier !== undefined) next.service_tier = settings.service_tier;
              yield* attempt(() => runtime.settings(next)).pipe(
                Effect.andThen(() =>
                  Effect.tapError(save({ ...entry, settings: next }), () =>
                    Effect.sync(() => {
                      // They may be stored even so. The next use reads which ones are.
                      current = undefined;
                    }),
                  ),
                ),
              );
              entry.settings = next;
            }),
          ),
        exists: identity.pipe(
          Effect.map((entry) => !!entry),
          task,
        ),
        open: (opts) => ensureIdentity(opts?.model, opts?.as).pipe(Effect.as(name), task),
        threadState: ensureIdentity().pipe(
          Effect.map(({ id }) => threadStateStoreOf(values, id)),
          task,
        ),
        send: (text, opts) => Effect.asVoid(send(text, opts, "queue")),
        steer: (text, opts) => Effect.asVoid(send(text, opts, "steer")),
        prompt: (text, opts) => Effect.flatten(send(text, opts, "prompt")),
        interrupt: task(stop),
        withdraw: (id) =>
          task(
            Effect.gen(function* () {
              const entry = yield* identity;
              if (entry && id !== entry.active) {
                const { runtime, inbox } = yield* open();
                const result = yield* attempt(() => runtime.cancel(name, id, {}));
                if (result.dequeued || result.turn?.report.status === "cancelled") {
                  yield* attempt(() => inbox.clear(id));
                  const waiter = waiters.get(id);
                  if (waiter)
                    Deferred.doneUnsafe(
                      waiter,
                      Effect.fail(failure("Nanocode turn was withdrawn")),
                    );
                  waiters.delete(id);
                }
                update({ ...state, queued: queued(yield* attempt(() => runtime.pending(name))) });
              }
            }),
          ),
        state: task(
          Effect.gen(function* () {
            yield* resume;
            if (!driving && alarm) yield* alarm.cancel(name);
            return state;
          }),
        ),
        history: ({ after, take = 50, order }: HistoryOptions = {}) =>
          read(after, take + 1, order === "desc").pipe(
            Effect.map((all) => {
              const items = all.slice(0, take);
              return { items, next: all.length > take ? items.at(-1)?.seq : undefined };
            }),
            task,
          ),
        events: ({ after = 0 } = {}) =>
          Stream.callback((queue) =>
            Effect.acquireRelease(
              task(
                Effect.gen(function* () {
                  const before = revision;
                  const entries = yield* read(after);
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
                  followers.set(follow, queue);
                  if (revision !== before) notify();
                  return follow;
                }),
              ),
              (follow) => Effect.sync(() => void followers.delete(follow)),
            ),
          ),
      };
      const remove: Held["remove"] = (claim) =>
        task(
          Effect.gen(function* () {
            const row = yield* identity;
            if (!row) {
              yield* forgetStored(name);
              // Whoever waits for this can still start one here, so it stays in `sessions`.
              unfollow();
              if (alarm) yield* alarm.cancel(name);
              return;
            }
            yield* claim(row.id);
            deleted = true;
            let unknown = false;
            yield* Effect.gen(function* () {
              if (pool.idle?.entry === row) {
                opened = pool.idle;
                pool.idle = undefined;
              }
              yield* stop;
              if (inFlight) yield* inFlight.pipe(Fiber.join, Effect.exit);
              rejectAll(new Error("Session was deleted"));
              driving = false;
              yield* closeIdle;
              if (sandboxes) yield* sandboxes.remove("nc-" + row.id);
              yield* attempt(() => tables(row.id).remove(name)).pipe(
                // A lost reply doesn't say whether the session is gone, so ask the store.
                Effect.catch((failed) =>
                  values.get(key).pipe(
                    Effect.tapError(() =>
                      Effect.sync(() => {
                        // Still unknown: whoever uses the session next reads it from the store.
                        unknown = true;
                        forget("The session may have been deleted");
                      }),
                    ),
                    Effect.flatMap((stored) =>
                      stored === undefined ? Effect.void : Effect.fail(failed),
                    ),
                  ),
                ),
              );
              forget();
            }).pipe(
              Effect.tapCause(() =>
                Effect.sync(() => {
                  deleted = unknown;
                }),
              ),
            );
            // The session is gone whether or not this succeeds: an alarm that finds none stops.
            if (alarm) yield* alarm.cancel(name);
          }),
        );
      return {
        session,
        remove,
        id: identity.pipe(
          Effect.map((entry) => entry?.id),
          task,
        ),
        lastId: () => current?.id,
        busy: () => driving || !!opened || (!!current && pool.idle?.entry === current),
        users: 0,
      };
    }

    /** A session by name. It is held in memory only while one of its operations runs. */
    const sessionFor = (name: string, options: EngineSessionOptions): ManagedSession => {
      let seen: string | undefined;
      const hold = Effect.acquireRelease(
        Effect.sync(() => {
          const held = sessions.get(name) ?? make(name, options);
          sessions.set(name, held);
          held.users++;
          return held;
        }),
        (held) =>
          Effect.sync(() => {
            held.users--;
            settle(name);
          }),
      );
      /** The session, unless the one this was used with before was deleted since. */
      const same = Effect.tap(hold, (held) =>
        Effect.flatMap(held.id, (id) => {
          if (seen !== undefined && id !== seen) return refuse("Session was deleted");
          seen = id;
          return Effect.void;
        }),
      );
      const on = <A, E>(use: (session: Held["session"]) => Effect.Effect<A, E, RuntimeContext>) =>
        same.pipe(
          Effect.flatMap((held) =>
            Effect.ensuring(
              use(held.session),
              // The operation may have made the session.
              Effect.sync(() => {
                seen ??= held.lastId();
              }),
            ),
          ),
          Effect.scoped,
        );
      return {
        exists: on((s) => s.exists),
        open: (opened) => on((s) => s.open(opened)),
        threadState: on((s) => s.threadState),
        send: (text, sent) => on((s) => s.send(text, sent)),
        steer: (text, sent) => on((s) => s.steer(text, sent)),
        prompt: (text, sent) => on((s) => s.prompt(text, sent)),
        withdraw: (id) => on((s) => s.withdraw(id)),
        interrupt: on((s) => s.interrupt),
        state: on((s) => s.state),
        history: (options) => on((s) => s.history(options)),
        events: (options) =>
          same.pipe(
            Effect.map(({ session }) => session.events(options)),
            Stream.unwrap,
          ),
        delete: hold.pipe(
          Effect.flatMap((held) =>
            held.remove((id) => {
              // Deleting twice is fine, but not deleting the one started since.
              if (seen !== undefined && id !== seen) return refuse("Session was deleted");
              seen = id;
              return Effect.void;
            }),
          ),
          Effect.scoped,
        ),
        snapshot: on((s) => s.snapshot),
        compact: on((s) => s.compact),
        preconnect: on((s) => s.preconnect),
        sideQuestion: (question) => on((s) => s.sideQuestion(question)),
        settings: (settings) => on((s) => s.settings(settings)),
        subagents: {
          agents: on((s) => s.subagents.agents),
          agentsPage: (options) => on((s) => s.subagents.agentsPage(options)),
          events: (id, options) => on((s) => s.subagents.events(id, options)),
          sendUserMessage: (id, message, priority) =>
            on((s) => s.subagents.sendUserMessage(id, message, priority)),
          sideQuestion: (id, question) => on((s) => s.subagents.sideQuestion(id, question)),
          setBudget: (id, usd) => on((s) => s.subagents.setBudget(id, usd)),
          interrupt: (id) => on((s) => s.subagents.interrupt(id)),
          close: (id) => on((s) => s.subagents.close(id)),
        },
      };
    };
    return {
      values,
      keepsValues: true,
      toolName: (tool, offer) => {
        if (!isTool(tool) && !isToolTag(tool)) return String(tool);
        if (!offer || !nativeTools(hostTools(offer.tools).listed, context).full)
          return toolNameOn(tool);
        const { options } = Context.getUnsafe(context, offer.model);
        return toolNameOn(tool, options instanceof Native ? options.identity.provider : "claude");
      },
      session: sessionFor,
    } satisfies Engine;
  });
}

/**
 * Run AI.Process sessions on Nanocode. The process chooses
 * the model and tools. Each session has a separate SQLite GateLog.
 *
 * ### Running a process on Nanocode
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
