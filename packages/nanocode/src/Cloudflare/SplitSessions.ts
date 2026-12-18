import {
  HarnessError,
  type HistoryOptions,
  type Reply,
  type SendOptions,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import {
  NotStarted,
  type ProcessService,
  type ProcessTag,
  type Session,
} from "@alchemy.run/ai/Process";
import type { SessionEntry, SessionEvent } from "@alchemy.run/ai/Session";
import { threadStateOf } from "@alchemy.run/ai/ThreadState";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as RequestContext from "alchemy/RequestContext";
import { sanitizeKey, type RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import type * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Contracts } from "nanocode-ts";
import { AuthorizationError, ModelUnavailable, harnessError, storageError } from "../Errors.ts";
import { Actor, type DeclaredProcess, wireModel } from "../internal/declaredProcess.ts";
import { stateStore, type Operation } from "../internal/sessionState.ts";
import type { Snapshot } from "../internal/splitIndex.ts";
import { SplitLog, childSequence } from "../internal/splitLog.ts";
import { serveSession } from "../internal/splitSocket.ts";
import { contextWindow } from "../Models.ts";

/** How each turn of a session runs on the Split runner. */
export interface SplitSessionsOptions<R> {
  /**
   * The runner Worker of a `Split`: `Worker.ref("Agent")` for a Split
   * declared as `Split("Agent", …)`. It is resolved only at deploy, to bind
   * it as a service.
   */
  readonly runner: Effect.Effect<Worker, never, R>;
  /** The native backend. A session keeps the provider of its first turn. */
  readonly provider: "antigravity" | "claude" | "codex" | "pi";
  /** The model ID the runner sends to the provider. */
  readonly model: string;
  /** Agent allowlist. Enables persistent selection and shared AI.ThreadState. */
  readonly models?: readonly string[];
  /** @internal Provided by AgentSessions. */
  readonly declaration?: DeclaredProcess;
  /** Resolve the bearer from the current request on each operation. */
  readonly credential?: Effect.Effect<
    Redacted.Redacted<string>,
    AuthorizationError,
    RuntimeContext
  >;
  /**
   * The process's instructions, sent as each turn's `project_instructions`.
   * At most 32768 characters.
   */
  readonly instructions?: string;
  /**
   * The bearer token the runner's `authenticate` accepts. Bind the same
   * secret in the client Worker's `env`.
   */
  readonly token?: Config.Config<Redacted.Redacted<string>>;
  /** Single-account credential, bound at deploy by Agent.sessions. */
  readonly bindToken?: Redacted.Redacted<string>;
  /** Native turn settings sent with every turn. */
  readonly turn?: {
    readonly claude_orchestration?: Contracts.ClaudeOrchestration;
    readonly codex_orchestration?: Contracts.CodexOrchestration;
    readonly thinking?: Contracts.Thinking;
    readonly web_search?: boolean;
  };
  /**
   * How long `prompt` waits for the runner to finish the turn.
   * @default "5 minutes"
   */
  readonly timeout?: Duration.Input;
  /** Enable deletion when the runner provides authenticated session deletion. */
  readonly deleteSessions?: boolean;
}

type TurnReport = Contracts.TurnReport & { readonly ok?: { readonly message?: string } };

type Fetcher = { fetch(request: Request): Promise<Response> };

const unfinished = new Set(["queued", "running", "waiting"]);

const unsupported = (what: string) =>
  new HarnessError({
    message: `Nanocode SplitSessions does not support ${what}.`,
  });

/**
 * Run an `AI.Process` on Nanocode's native `Split` deployment. The session
 * Durable Objects stay on the Split's private Worker, which bundles no
 * WebAssembly. Each call goes from this Worker to the Split runner over a
 * service binding, using Nanocode's native HTTP protocol. The native API
 * stores the session, so a native client reads the same turns by key.
 *
 * Supports `send`, `prompt`, `history`, `events`, `status`, `interrupt` and `start`.
 * Agent.sessions also binds thread state and the agent's allowed models.
 * Status reflects the native log. Messages waiting in the runner before admission
 * appear only after Nanocode logs them. Deletion requires `deleteSessions`.
 * `steer` delivers to a running turn, or starts one when none accepts steering.
 * `serve` bridges the session stream to an AI.SessionClient socket on the calling Worker.
 * The runner's own options
 * define tools, egress and workspace. Use a process tag without an acting identity.
 *
 * Use `HarnessLive` with `DurableObjectSessions` for the complete harness.
 *
 * ### Running a process on a Split
 * **Example:** Bind the runner of `Split("Agent", …)`
 * ```typescript
 * import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
 * import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
 * import * as Config from "effect/Config";
 *
 * export const Sessions = SplitSessions(Notebook, {
 *   runner: Worker.ref("Agent"),
 *   provider: "claude",
 *   model: "claude-sonnet-5-5",
 *   instructions: "Answer in one sentence.",
 *   token: Config.Redacted("ACCESS_TOKEN"),
 * });
 * ```
 *
 * **Example:** Ask a session from a handler
 * ```typescript
 * const notebook = yield* Notebook;
 * const reply = yield* notebook.get("demo").prompt("Hello", { requestId: "first" });
 * ```
 *
 * @layer
 * @provides AI.Process
 */
export const SplitSessions = <Service, Name extends string, R, As = never>(
  process: ProcessTag<Service, Name, NoInfer<As>>,
  options: SplitSessionsOptions<R>,
) =>
  Layer.effect(
    process,
    Effect.gen(function* () {
      const declaration = options.declaration;
      const keys = declaration?.actorKeys ?? [];
      if (
        (declaration && declaration.name !== process.processName) ||
        !!keys.length !== ("~actsAs" in process && !!process["~actsAs"])
      )
        throw new Error("Use AgentSessions with the declared process and its request context");
      const binding = sanitizeKey(`${process.processName}NanocodeRunner`);
      const secret = binding + "Token";
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const worker = yield* Worker;
        const runner = yield* options.runner;
        yield* worker.bind`${binding}`({
          bindings: [
            { type: "service", name: binding, service: runner.workerName },
            ...(keys.length
              ? [
                  {
                    type: "service" as const,
                    name: binding + "Start",
                    service: runner.workerName,
                    entrypoint: "SessionStart",
                  },
                ]
              : []),
            ...(options.bindToken
              ? [{ type: "secret_text" as const, name: secret, text: options.bindToken }]
              : []),
          ],
        });
      }
      const env = yield* WorkerEnvironment;
      const token =
        globalThis.__ALCHEMY_RUNTIME__ && (options.token || options.bindToken)
          ? yield* options.token ?? Config.Redacted(secret)
          : undefined;
      if (options.credential && (options.token || options.bindToken))
        throw new Error("Choose one Nanocode credential source");
      const credential = options.credential
        ? Effect.mapError(options.credential, harnessError)
        : Effect.succeed(token);
      const timeout = options.timeout ?? "5 minutes";
      const turn = {
        ...(declaration && !declaration.codeMode
          ? {
              web_search: false,
              ...(options.provider === "claude"
                ? { claude_orchestration: "direct" as const }
                : options.provider === "codex"
                  ? { codex_orchestration: "direct" as const }
                  : {}),
            }
          : {}),
        provider: options.provider,
        model: options.model,
        ...options.turn,
        ...(options.instructions === undefined
          ? {}
          : { project_instructions: options.instructions }),
      };

      const open = async (
        token: Redacted.Redacted<string> | undefined,
        key: string,
        method: "GET" | "POST" | "DELETE",
        path: string,
        signal: AbortSignal,
        body?: unknown,
        stream = false,
      ) => {
        const start = path === "start";
        const fetcher = (env as Record<string, Fetcher | undefined>)[
          start ? binding + "Start" : binding
        ];
        if (start) path = "alchemy";
        if (!fetcher) throw new Error("Missing service binding " + binding);
        const name = encodeURIComponent(process.processName + "/" + key);
        return fetcher.fetch(
          new Request(`https://runner/sessions/${name}${path ? `/${path}` : ""}`, {
            method,
            signal,
            redirect: "manual",
            headers: {
              accept: stream ? "text/event-stream" : "application/json",
              ...(body === undefined ? {} : { "content-type": "application/json" }),
              ...(token === undefined ? {} : { authorization: `Bearer ${Redacted.value(token)}` }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        );
      };

      const refused = (status: number, text: string) =>
        status === 401 || status === 403
          ? harnessError(new AuthorizationError({ status, message: "Nanocode access denied" }))
          : new HarnessError({ message: `The Nanocode runner answered ${status}: ${text}` });
      const failure = (cause: unknown) =>
        cause instanceof HarnessError
          ? cause
          : new HarnessError({ message: "Unable to read the Nanocode runner response", cause });
      const request = (
        key: string,
        method: "GET" | "POST" | "DELETE",
        path: string,
        body?: unknown,
      ) =>
        Effect.flatMap(credential, (token) =>
          Effect.tryPromise({
            try: async (signal) => {
              const response = await open(token, key, method, path, signal, body);
              const text = await response.text();
              return {
                status: response.status,
                text,
                json: response.ok && text ? JSON.parse(text) : undefined,
              };
            },
            catch: failure,
          }),
        );

      const state = (key: string, operation: Operation) =>
        Effect.gen(function* () {
          if (!options.models) return yield* unsupported("Agent session state on a custom Split");
          const response = yield* operation.op === "model"
            ? request(key, "GET", "alchemy")
            : request(key, "POST", "alchemy", operation);
          if (response.status >= 500)
            return yield* storageError(new Error("Nanocode session storage unavailable"));
          if (response.status !== 200) return yield* refused(response.status, response.text);
          return response.json.result as string | boolean | undefined;
        });
      const validate = (tag?: AnyModel) =>
        Effect.gen(function* () {
          const model = tag ? wireModel(tag, !!declaration?.effectModels) : options.model;
          if (tag && declaration && !declaration.models.includes(tag))
            return yield* harnessError(new ModelUnavailable({ model }));
          if (!declaration && tag?.middleware.length)
            return yield* unsupported("model middleware on a remote runner");
          if (!(options.models ?? [options.model]).includes(model))
            return yield* harnessError(new ModelUnavailable({ model }));
          return model;
        });
      const select = (key: string, tag?: AnyModel, change = false) =>
        Effect.gen(function* () {
          const model = yield* validate(tag);
          if (!options.models || options.models.length === 1) return model;
          const chosen = yield* state(key, { op: change ? "change" : "select", model });
          if (typeof chosen !== "string" || !options.models.includes(chosen))
            return yield* harnessError(new ModelUnavailable({ model: String(chosen) }));
          return chosen;
        });

      const frames = (response: Response) =>
        Stream.fromReadableStream({
          evaluate: () => response.body!,
          onError: failure,
        }).pipe(
          Stream.decodeText,
          Stream.pipeThroughChannel(Sse.decode()),
          Stream.mapError(failure),
        );

      const follow = (key: string, log: SplitLog) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const bearer = yield* credential;
            const response = yield* Effect.tryPromise({
              try: (signal) =>
                open(
                  bearer,
                  key,
                  "GET",
                  "events?live=1&after=" + log.cursor,
                  signal,
                  undefined,
                  true,
                ),
              catch: failure,
            });
            if (
              !response.ok ||
              !response.body ||
              !response.headers.get("content-type")?.includes("text/event-stream")
            )
              return yield* refused(response.status, "Expected an event stream");
            return frames(response).pipe(
              Stream.mapEffect((frame) =>
                Effect.try({
                  try: () => log.accept(JSON.parse(frame.data), frame.event === "live"),
                  catch: failure,
                }),
              ),
              Stream.flatMap(Stream.fromIterable),
              Stream.concat(
                Stream.fail(new HarnessError({ message: "Nanocode event stream ended" })),
              ),
            );
          }),
        );

      const replay = (key: string, log: SplitLog) =>
        Stream.paginate(log.cursor, (after) =>
          Effect.gen(function* () {
            const answer = yield* request(key, "GET", "events?after=" + after);
            if (answer.status !== 200) return yield* refused(answer.status, answer.text);
            const page = answer.json as Contracts.LogPage;
            const updates = page.events.flatMap((event) => log.accept(event));
            if (!page.has_more || page.next_cursor >= childSequence)
              return [updates, Option.none<number>()] as const;
            if (log.cursor <= after)
              return yield* new HarnessError({ message: "Nanocode log cursor did not advance" });
            return [updates, Option.some(log.cursor)] as const;
          }),
        );

      const snapshot = (key: string, history: HistoryOptions = { take: 0 }) =>
        Effect.gen(function* () {
          const model =
            options.models && options.models.length > 1
              ? yield* state(key, { op: "model" })
              : undefined;
          const size = contextWindow(
            options.provider,
            typeof model === "string" ? model : options.model,
          );
          if (options.models) {
            const query = new URLSearchParams({
              history: "1",
              order: history.order ?? "asc",
              take: String(history.take ?? 50),
            });
            if (history.after !== undefined) query.set("after", String(history.after));
            const response = yield* request(key, "GET", "alchemy?" + query);
            if (response.status !== 200) return yield* refused(response.status, response.text);
            const { checkpoint, entries, next } = response.json as Snapshot;
            return { log: new SplitLog(size, checkpoint), entries, next };
          }
          const log = new SplitLog(size);
          const entries: SessionEntry[] = [];
          yield* replay(key, log).pipe(
            Stream.runForEach((update) =>
              Effect.sync(() => {
                if (update.type === "item") entries.push({ seq: update.seq, item: update.item });
              }),
            ),
          );
          const { order, after, take = 50 } = history;
          const desc = order === "desc";
          if (desc) entries.reverse();
          const all = entries.filter(
            ({ seq }) => after === undefined || (desc ? seq < after : seq > after),
          );
          return {
            log,
            entries: all.slice(0, take),
            next: all.length > take ? all[take - 1]?.seq : undefined,
          };
        });

      const promptTurn = (key: string, body: unknown) =>
        Effect.gen(function* () {
          const bearer = yield* credential;
          const response = yield* Effect.tryPromise({
            try: (signal) => open(bearer, key, "POST", "turns", signal, body, true),
            catch: failure,
          });
          if (
            !response.headers.get("content-type")?.includes("text/event-stream") ||
            !response.body
          ) {
            const text = yield* Effect.tryPromise({ try: () => response.text(), catch: failure });
            return {
              status: response.status,
              text,
              json: response.ok
                ? yield* Effect.try({ try: () => JSON.parse(text), catch: failure })
                : undefined,
            };
          }
          let error: { status: number; body: string } | undefined;
          yield* frames(response).pipe(
            Stream.runForEach((frame) =>
              Effect.try({
                try: () => {
                  if (frame.event === "error") error = JSON.parse(frame.data);
                },
                catch: failure,
              }),
            ),
          );
          // A streamed turn ends without a report. Read the persisted answer by ID,
          // including on replay when the runner emits no new log entries.
          return error
            ? { status: error.status, text: error.body, json: undefined }
            : { status: 202, text: "", json: { status: "running" } };
        });

      const submit = (
        key: string,
        text: string,
        given?: SendOptions,
        delivery: "send" | "steer" | "prompt" = "send",
      ) =>
        Effect.gen(function* () {
          if (keys.length) {
            const response = yield* request(key, "GET", "alchemy");
            if (response.status === 412)
              return yield* new NotStarted({ process: process.processName, key });
            if (response.status !== 200) return yield* refused(response.status, response.text);
          }
          const model = yield* select(key, given?.model, !!given?.model);
          const requestId = given?.requestId ?? SecureRandom.uuidV4Unsafe();
          // The SDK accepts steers for an idle session while its lease is warm.
          const steer = delivery === "steer" && (yield* snapshot(key)).log.active !== undefined;
          const body = {
            ...turn,
            model,
            prompt: text,
            request_id: requestId,
            ...(steer ? { steer: true } : {}),
          };
          let answer = yield* (
            delivery === "prompt" ? promptTurn(key, body) : request(key, "POST", "turns", body)
          ).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (answer) =>
                answer.status !== 503 &&
                !(
                  answer.status === 409 &&
                  (answer.text.includes("runner lease moved") ||
                    answer.text.includes('"code":"lease_moved"'))
                ),
              times: 4,
            }),
          );
          if (
            steer &&
            answer.status === 409 &&
            answer.text ===
              JSON.stringify({
                error: "no running turn takes steering; submit the message as a turn",
              })
          ) {
            answer = yield* request(key, "POST", "turns", { ...body, steer: false });
          }
          if (answer.status !== 200 && answer.status !== 202)
            return yield* refused(answer.status, answer.text);
          return { requestId, report: answer.json as TurnReport };
        });

      const replyOf = (report: TurnReport): Effect.Effect<Reply, HarnessError> => {
        if (report.status === "completed")
          return Effect.succeed({ text: report.ok?.message ?? "" });
        const detail =
          typeof report.error === "string" ? report.error : JSON.stringify(report.error ?? null);
        return Effect.fail(
          new HarnessError({ message: `Turn ${report.request_id} ${report.status}: ${detail}` }),
        );
      };

      const settle = (key: string, requestId: string) =>
        request(key, "GET", `turns/${encodeURIComponent(requestId)}`).pipe(
          Effect.flatMap((answer) =>
            answer.status === 404 || answer.status === 503
              ? Effect.succeed(undefined)
              : answer.status === 200
                ? Effect.succeed(answer.json as TurnReport)
                : Effect.fail(refused(answer.status, answer.text)),
          ),
          // The prompt deadline covers both submission and waiting for the persisted report.
          (poll) =>
            Stream.fromEffectSchedule(
              poll,
              Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("5 seconds")]),
            ),
          Stream.filter(
            (report): report is TurnReport =>
              report !== undefined && !unfinished.has(report.status),
          ),
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onSome: replyOf,
              onNone: () =>
                Effect.fail(new HarnessError({ message: `Turn ${requestId} has no final report` })),
            }),
          ),
        );

      const session = (key: string): Session => {
        const send: Session["send"] = (text, given) => Effect.asVoid(submit(key, text, given));
        return {
          send,
          steer: (text, given) => Effect.asVoid(submit(key, text, given, "steer")),
          prompt: (text, given) =>
            Effect.flatMap(submit(key, text, given, "prompt"), ({ requestId, report }) =>
              unfinished.has(report.status) ||
              (report.status === "completed" && report.ok?.message === undefined)
                ? settle(key, requestId)
                : replyOf(report),
            ).pipe(
              Effect.timeoutOrElse({
                duration: timeout,
                orElse: () =>
                  Effect.fail(new HarnessError({ message: "Nanocode prompt timed out" })),
              }),
            ),
          withdraw: () => Effect.fail(unsupported("withdraw")),
          interrupt: Effect.gen(function* () {
            const { log } = yield* snapshot(key);
            if (!log.active) return;
            const path = "turns/" + encodeURIComponent(log.active);
            const current = yield* request(key, "GET", path);
            if (current.status !== 200) return yield* refused(current.status, current.text);
            if (current.json.status !== "running" && current.json.status !== "waiting") return;
            const result = yield* request(key, "POST", path + "/cancel");
            if (result.status !== 200 && result.status !== 202)
              return yield* refused(result.status, result.text);
          }),
          status: snapshot(key).pipe(Effect.map(({ log }) => log.state())),
          state: (declared) => {
            const value = declared.in(stateStore((action) => Effect.orDie(state(key, action))));
            const read = <A>(operation: Effect.Effect<A, never, RuntimeContext>) =>
              Effect.catchDefect(operation, (cause) =>
                Effect.fail(cause instanceof HarnessError ? cause : storageError(cause)),
              );
            return threadStateOf<typeof declared.spec.initial, HarnessError>(read(value), {
              set: (next) => read(value.set(next)),
              update: (change) => read(value.update(change)),
            });
          },
          history: (history) =>
            Effect.map(snapshot(key, history ?? {}), ({ entries, next }) => ({
              items: entries,
              next,
            })),
          events: ({ after = 0 } = {}) =>
            Stream.unwrap(
              Effect.gen(function* () {
                let page = yield* snapshot(key, { after, take: 500 });
                const entries = page.entries;
                while (page.next !== undefined) {
                  page = yield* snapshot(key, { after: page.next, take: 500 });
                  entries.push(...page.entries);
                }
                const log = page.log;
                const initial: SessionEvent[] = [log.status()];
                for (const entry of entries)
                  if (entry.seq > after) initial.push({ type: "item", ...entry });
                initial.push(log.draft());
                // After eviction the live hub may have lost its recent events.
                // Catch up from the persisted log before reopening the stream.
                let first = true;
                const updates = Stream.suspend(() => {
                  const live = follow(key, log);
                  if (!first) return Stream.concat(replay(key, log), live);
                  first = false;
                  return live;
                });
                // A turn admitted before the runner observes the subscription can
                // finish without publishing to the live hub. Read only new log rows.
                const catchUp = Stream.fromEffect(Effect.sleep("2 seconds")).pipe(
                  Stream.flatMap(() => replay(key, log)),
                );
                return Stream.concat(
                  Stream.fromArray(initial),
                  Stream.merge(updates, catchUp).pipe(
                    Stream.filter((update) => update.type !== "item" || update.seq > after),
                    Stream.retry(
                      Schedule.recurs(4).pipe(
                        Schedule.addDelay(() => Effect.succeed("500 millis")),
                      ),
                    ),
                  ),
                );
              }),
            ),
          serve: (request, options) => serveSession(session(key), request, options),
        };
      };

      const service: ProcessService<As> = {
        "~exists": declaration
          ? (key) =>
              Effect.gen(function* () {
                if (!keys.length) {
                  const response = yield* request(key, "GET", "alchemy?exists");
                  if (response.status !== 200)
                    return yield* refused(response.status, response.text);
                  return response.json.exists === true;
                }
                const actor = yield* Actor;
                if (!actor) return false;
                const result = yield* request(key, "POST", "start", {
                  check: true,
                  actor,
                  model: options.model,
                });
                if (result.status === 403) return false;
                if (result.status !== 204) return yield* refused(result.status, result.text);
                return true;
              })
          : undefined,
        start: (
          key: string,
          given?: { model?: AnyModel; as?: Context.Context<never>; "~as"?: RequestContext.Json },
        ) =>
          Effect.gen(function* () {
            if (!keys.length) return yield* Effect.asVoid(select(key, given?.model));
            const model = yield* validate(given?.model);
            const context = given?.as;
            if (!given?.["~as"] && (!context || keys.some((k) => !context.mapUnsafe.has(k))))
              return yield* refused(403, "");
            const captured =
              given?.["~as"] ??
              (yield* RequestContext.capture.pipe(Effect.provideContext(context!)));
            if (keys.some((k) => !Object.hasOwn(captured, k))) return yield* refused(403, "");
            const actor = Object.fromEntries(keys.map((k) => [k, captured[k]]));
            const response = yield* request(key, "POST", "start", { actor, model });
            if (response.status !== 204) return yield* refused(response.status, response.text);
          }),
        get: session,
        delete: (key) =>
          options.deleteSessions
            ? Effect.flatMap(request(key, "DELETE", ""), (answer) =>
                answer.status >= 200 && answer.status < 300
                  ? Effect.void
                  : Effect.fail(refused(answer.status, answer.text)),
              )
            : Effect.fail(unsupported("delete without deleteSessions enabled")),
      };
      return service;
    }),
  );
