import {
  HarnessError,
  type HistoryOptions,
  type Reply,
  type SendOptions,
} from "@alchemy.run/ai/Harness";
import type { AnyModel } from "@alchemy.run/ai/Model";
import {
  captureAs,
  NotStarted,
  type ProcessService,
  type ProcessTag,
  type Session,
  stateIn,
} from "@alchemy.run/ai/Process";
import type { SessionEntry, SessionEvent } from "@alchemy.run/ai/Session";
import { threadStateOf } from "@alchemy.run/ai/ThreadState";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import * as Output from "alchemy/Output";
import type * as RequestContext from "alchemy/RequestContext";
import { escapeKey, type RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import type * as Context from "effect/Context";
import { SecureRandom } from "effect/crypto";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Contracts } from "nanocode-ts";
import { LiveEvent as NativeEvent } from "nanocode-ts/client";
import { ConfigurationError } from "../ConfigurationError.ts";
import {
  AuthorizationError,
  ModelUnavailable,
  SessionDeleted,
  harnessError,
  storageError,
} from "../Errors.ts";
import { type DeclaredProcess, wireModel } from "../internal/declaredProcess.ts";
import { over, takeRunning, type Live } from "../internal/feed.ts";
import { unusableRequestId } from "../internal/requestId.ts";
import * as Retry from "../internal/retry.ts";
import { Generation, refused, remoteFailure, runnerClient } from "../internal/runnerClient.ts";
import {
  stateStore,
  type Answer,
  type Operation,
  type Selected,
} from "../internal/sessionState.ts";
import type { Snapshot } from "../internal/splitIndex.ts";
import { SplitLog, childSequence } from "../internal/splitLog.ts";
import { serveSession } from "../internal/splitSocket.ts";
import { contextWindow } from "../Models.ts";
import {
  SubagentsTypeId,
  type AgentsPageOptions,
  type ManagesSubagents,
  type Subagents,
} from "../Subagents.ts";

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
   * At most 32768 characters. Pi and Antigravity do not read them: set the
   * instructions on the `Agent` instead.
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

const LoggedEvent = Schema.Struct({
  seq: Schema.Number,
  request_id: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
  event: Schema.Unknown,
});
// Nanocode omits seq from live frames because they have no persisted cursor.
const LiveEvent = Schema.Struct({
  ...LoggedEvent.fields,
  seq: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
});
const Extra = Schema.Record(Schema.String, Schema.Unknown);
const TurnReport = Schema.StructWithRest(
  Schema.Struct({
    request_id: Schema.String,
    status: Schema.String,
    // False when the runner gave the turn up, for example after its session kept crashing.
    ok: Schema.Union([
      Schema.StructWithRest(Schema.Struct({ message: Schema.optional(Schema.String) }), [Extra]),
      Schema.Literal(false),
    ]).pipe(Schema.NullOr, Schema.optional),
  }),
  [Extra],
);
type TurnReport = typeof TurnReport.Type;
const decodeReport = Schema.decodeUnknownEffect(TurnReport);
const answerOf = ({ ok }: TurnReport) => (ok ? ok.message : undefined);
type TurnInput = Omit<Remote.CreateTurnRequest, "session">;

/** What another session's tool sends with: also what the session must act as. */
type SendWith = SendOptions & { readonly "~as"?: RequestContext.Json };

const pending = (request_id: string): TurnReport => ({ request_id, status: "running" });
/** The report a logged event carries, when it is the end of this request. */
const reportOf =
  (request_id: string) =>
  (event: typeof LoggedEvent.Type): TurnReport | undefined => {
    const frame = NativeEvent.fromLogged(event as Contracts.LoggedEvent);
    if (frame?.type !== "turn" || frame.request_id !== request_id) return;
    const { status, message, error } = frame;
    if (typeof status !== "string") return;
    return { request_id, status, ok: typeof message === "string" ? { message } : null, error };
  };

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
 * @peer @alchemy.run/cloudflare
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
        return yield* Effect.die(
          new ConfigurationError({
            message: "Use AgentSessions with the declared process and its request context",
          }),
        );
      if (options.instructions && (options.provider === "pi" || options.provider === "antigravity"))
        return yield* Effect.die(
          new ConfigurationError({
            message: `Nanocode does not give a turn's instructions to ${options.provider}. Set the instructions on its Agent.`,
          }),
        );
      // A session is named `<process>/<key>`, and a key can have a slash. On one runner,
      // "a/b" on key "c" would be "a" on key "b/c".
      if (process.processName.includes("/"))
        return yield* Effect.die(
          new ConfigurationError({
            message: `A process on a Nanocode runner can't have a slash in its name: ${process.processName}`,
          }),
        );
      // The binding of a process hosted here ends in `Process`, never in `_`.
      const binding = "NanocodeProcess_" + escapeKey(process.processName) + "_";
      const secret = binding + "Token";
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const worker = yield* Worker;
        const target = yield* options.runner;
        yield* Output.claimTarget(
          worker,
          binding,
          target.workerName,
          `Reach the sessions of ${process.processName} on one runner, or from different Workers.`,
        );
        yield* worker.bind`${binding}`({
          bindings: [{ type: "service", name: binding, service: target.workerName }],
        });
        // On their own, so another client of these sessions that has neither keeps them.
        if (keys.length)
          yield* worker.bind`${binding + "Start"}`({
            bindings: [
              {
                type: "service",
                name: binding + "Start",
                service: target.workerName,
                entrypoint: "SessionStart",
              },
            ],
          });
        if (options.bindToken) {
          yield* Output.claimKey(
            worker,
            secret,
            Output.isOutput(options.bindToken)
              ? Output.ownerOf(options.bindToken)
              : Redacted.value(options.bindToken),
            `Use one token for the sessions of ${process.processName}.`,
          );
          yield* worker.bind`${secret}`({
            bindings: [{ type: "secret_text", name: secret, text: options.bindToken }],
          });
        }
      }
      const token =
        globalThis.__ALCHEMY_RUNTIME__ && (options.token || options.bindToken)
          ? yield* options.token ?? Config.Redacted(secret)
          : undefined;
      if (options.credential && (options.token || options.bindToken))
        return yield* Effect.die(
          new ConfigurationError({ message: "Choose one Nanocode credential source" }),
        );
      const credential = options.credential
        ? Effect.mapError(options.credential, harnessError)
        : Effect.succeed(token);
      const timeout = options.timeout ?? "5 minutes";
      const direct = declaration !== undefined && !declaration.codeMode;
      // Nanocode binds orchestration at a session's first turn, whoever sent it.
      // Later turns leave it out, to run with what the session has.
      const first = !direct
        ? {}
        : options.provider === "claude"
          ? { claude_orchestration: "direct" as const }
          : options.provider === "codex"
            ? { codex_orchestration: "direct" as const }
            : {};
      const turn = {
        ...(direct ? { web_search: false } : {}),
        provider: options.provider,
        ...options.turn,
        ...(options.instructions === undefined
          ? {}
          : { project_instructions: options.instructions }),
      };

      const nameOf = (key: string) => process.processName + "/" + key;
      const runner = yield* runnerClient(binding, credential);
      const { remote, stream } = runner;
      const state = (key: string, operation: Operation) =>
        Effect.gen(function* () {
          if (!options.models) return yield* unsupported("Agent session state on a custom Split");
          const response = yield* runner.write(nameOf(key), operation);
          if (response.status >= 500)
            return yield* storageError(new Error("Nanocode session storage unavailable"));
          if (response.status !== 200) return yield* refused(response.status, response.text);
          return response.json as Answer;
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
      const select = (key: string, tag?: AnyModel) =>
        Effect.gen(function* (): Effect.fn.Return<
          Selected & { generation?: string },
          HarnessError,
          RuntimeContext
        > {
          const model = yield* validate(tag);
          if (!options.models) return { model, bound: false };
          const { result: chosen, generation } = yield* state(key, { op: "select", model });
          if (typeof chosen !== "object" || !options.models.includes(chosen.model))
            return yield* harnessError(new ModelUnavailable({ model: JSON.stringify(chosen) }));
          return { ...chosen, generation };
        });

      /** The runner's live feed after `after`, and each event with whether it is only live. */
      const follow = (key: string, after: number) =>
        stream(
          Remote.streamEvents({
            session: nameOf(key),
            accept: "text/event-stream",
            live: "1",
            after,
          }),
        ).pipe(
          Stream.mapEffect((frame) => {
            const live = frame.event === "live";
            return Schema.decodeEffect(live ? LiveEvent : LoggedEvent)(frame.data).pipe(
              Effect.map((event) => ({ event, live })),
            );
          }),
          Stream.mapError(remoteFailure),
          Stream.concat(Stream.fail(new HarnessError({ message: "Nanocode event stream ended" }))),
        );

      /** All of a custom Split's log, which has no index to ask. */
      const readLog = (key: string) =>
        Stream.paginate(0, (after) =>
          Effect.gen(function* () {
            const page = yield* remote(Remote.listEvents({ session: nameOf(key), after })).pipe(
              Effect.mapError(remoteFailure),
            );
            const rows = page.events.filter(({ seq }) => seq < childSequence);
            if (!page.has_more || page.next_cursor >= childSequence)
              return [rows, Option.none<number>()] as const;
            if (page.next_cursor <= after)
              return yield* new HarnessError({ message: "Nanocode log cursor did not advance" });
            return [rows, Option.some(page.next_cursor)] as const;
          }),
        ).pipe(Stream.runCollect);

      // The runner gives a turn up when its session keeps crashing, and says so in the
      // turn's report alone. The log then still shows it as running, or as queued,
      // until it is told with `end`.
      const givenUp = (key: string, log: SplitLog) =>
        Effect.gen(function* () {
          const found: Array<{ id: string; error: unknown }> = [];
          const check = (request_id: string) =>
            remote(Remote.getTurn({ session: nameOf(key), request_id })).pipe(
              Effect.map(({ status, ok, error }) => {
                const lost = status === "failed" && ok === false;
                if (lost) found.push({ id: request_id, error });
                return lost;
              }),
              // Without a report the log is all there is to go by.
              Effect.orElseSucceed(() => false),
            );
          if (log.active) yield* check(log.active);
          // They run in order, so the ones after a message that still waits do too.
          for (const { id } of log.state().queued) if (!(yield* check(id))) break;
          return found;
        });
      const end = (log: SplitLog, lost: Effect.Success<ReturnType<typeof givenUp>>) =>
        lost.flatMap(({ id, error }) => log.giveUp(id, error));

      const unstarted = refused(412, "the session was never started");

      const snapshot = (key: string, history: HistoryOptions = { take: 0 }, follows = false) =>
        Effect.gen(function* () {
          if (options.models) {
            const query = new URLSearchParams({
              history: "1",
              order: history.order ?? "asc",
              take: String(history.take ?? 50),
            });
            if (follows) query.set("completed", "1");
            if (history.after !== undefined) query.set("after", String(history.after));
            const response = yield* runner.read(nameOf(key), query.toString());
            // The runner answers 412 for a session that was never started as someone.
            if (response.status === 412)
              return {
                log: new SplitLog(undefined),
                entries: [] as SessionEntry[],
                next: undefined,
                generation: undefined,
                feed: { id: "", seq: 0 },
                absent: true,
              };
            if (response.status !== 200) return yield* refused(response.status, response.text);
            const found = response.json as Snapshot;
            const { checkpoint, entries, next, completed, steers, generation, feed } = found;
            const size =
              found.contextWindow ?? contextWindow(options.provider, found.model ?? options.model);
            return {
              log: new SplitLog(size, checkpoint, new Set(completed), new Set(steers)),
              entries,
              next,
              generation,
              feed,
            };
          }
          const logged = Array.from(yield* readLog(key));
          const answer = yield* runner.live(nameOf(key));
          if (answer.status !== 200) return yield* refused(answer.status, answer.text);
          const live = answer.json as Live;
          const finished = new Set<string>();
          const size = contextWindow(options.provider, options.model);
          const log = new SplitLog(size, undefined, finished);
          const entries = logged
            .splice(0, over(logged))
            .flatMap((event) => log.accept(event))
            .flatMap((update) =>
              update.type === "item" ? [{ seq: update.seq, item: update.item }] : [],
            );
          log.settle();
          entries.push(...takeRunning(log, live.rows, logged, finished));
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
            generation: undefined,
            feed: live.position,
          };
        });

      /** All a session holds after `after`, to go on from with its live feed. */
      const snapshotAfter = (key: string, after: number) =>
        Effect.gen(function* () {
          // The runner's index caps a page. A custom Split has none, so each page reads its whole log.
          const take = options.models ? 500 : Infinity;
          let page = yield* snapshot(key, { after, take }, true);
          const { entries, generation } = page;
          while (page.next !== undefined) {
            page = yield* snapshot(key, { after: page.next, take }, true).pipe(
              Effect.provideService(Generation, generation),
            );
            entries.push(...page.entries);
          }
          return { ...page, entries, generation };
        });

      const settle = (session: string, request_id: string) =>
        Retry.retryTransient(remote(Remote.getTurn({ session, request_id }))).pipe(
          Effect.flatMap(decodeReport),
          Effect.catchTag("NotFound", () => Effect.succeed(pending(request_id))),
          Effect.mapError(remoteFailure),
          // The prompt deadline covers both submission and waiting for the persisted report.
          Effect.repeat({
            while: (report) => unfinished.has(report.status),
            schedule: Schedule.min([
              Schedule.exponential("500 millis"),
              Schedule.spaced("5 seconds"),
            ]),
          }),
        );

      const promptTurn = (session: string, body: TurnInput) =>
        Effect.gen(function* () {
          const persisted = settle(session, body.request_id);
          const streamed = stream(
            Remote.streamTurn({ session, accept: "text/event-stream", ...body }),
          ).pipe(
            // Another runner can take the session after the stream opened. Distilled
            // types that answer on a response, not on a frame of the stream.
            Stream.mapError((error) =>
              error._tag === "UnknownNanocodeError" && error.code === "lease_moved"
                ? new Remote.RunnerLeaseMoved({
                    message: error.message,
                    code: error.code,
                    request_id: body.request_id,
                  })
                : error,
            ),
            Stream.filter(({ event }) => event !== "live"),
            Stream.mapEffect(({ data }) => Schema.decodeEffect(LoggedEvent)(data)),
            Stream.map(reportOf(body.request_id)),
            Stream.filter((report) => report !== undefined),
            // The runner sends a turn's result before it commits the turn, and closes
            // the stream after. Until then the turn can still fail or be missing from history.
            Stream.runLast,
            Effect.map(Option.getOrElse(() => pending(body.request_id))),
          );
          // Cancellation can reach the turn endpoint before the response stream closes.
          // A poll that fails says nothing of the turn: the stream still decides.
          const backgroundPoll = Effect.delay(persisted, "5 seconds").pipe(
            Effect.catch(() => Effect.never),
          );
          const report = yield* Effect.raceFirst(streamed, backgroundPoll);
          if (
            unfinished.has(report.status) ||
            (report.status === "completed" && answerOf(report) === undefined)
          )
            return yield* persisted;
          return report;
        });

      // A session that acts as someone must be started, by this caller, before it is used.
      const started = (key: string) =>
        Effect.gen(function* () {
          if (!keys.length) return;
          const response = yield* runner.read(nameOf(key));
          if (response.status === 412)
            return yield* new NotStarted({ process: process.processName, key });
          if (response.status !== 200) return yield* refused(response.status, response.text);
        });

      /** Whether the session acts as `as`: then its generation, for what is sent to it next. */
      const acting = (key: string, as: RequestContext.Json) =>
        Effect.gen(function* () {
          if (!keys.length) return;
          const missing = new NotStarted({ process: process.processName, key });
          if (!keys.every((k) => Object.hasOwn(as, k))) return yield* missing;
          const actor = Object.fromEntries(keys.map((k) => [k, as[k]]));
          const check = { check: true, actor, model: options.model };
          const response = yield* runner.start(nameOf(key), check);
          if (response.status === 403) return yield* missing;
          if (response.status !== 200) return yield* refused(response.status, response.text);
          return (response.json as { generation: string }).generation;
        });

      const children = (key: string): Subagents => {
        const agent = (agent_id: number) => ({ session: nameOf(key), agent_id });
        const call = <A, E>(operation: Effect.Effect<A, E, Remote.NanocodeOpContext>) =>
          Effect.andThen(started(key), remote(operation).pipe(Effect.mapError(remoteFailure)));
        // Like the SDK's own client, resend only reads.
        const read = <A, E>(operation: Effect.Effect<A, E, Remote.NanocodeOpContext>) =>
          Effect.andThen(
            started(key),
            Retry.retryTransient(remote(operation)).pipe(Effect.mapError(remoteFailure)),
          );
        // The SDK types agents loosely; the runner answers with its own contracts.
        const agentsPage = ({ after, limit = 100 }: AgentsPageOptions = {}) =>
          Remote.listSubagents({ session: nameOf(key), after, limit }).pipe(
            read,
            Effect.map((page) => ({
              agents: page.agents as ReadonlyArray<Contracts.AgentDirectoryEntry>,
              next_after_agent_id: page.next_after_agent_id ?? null,
            })),
          );
        return {
          agents: Stream.paginate(undefined as number | undefined, (after) =>
            Effect.map(agentsPage({ after }), (page) => [
              page.agents,
              Option.fromNullishOr(page.next_after_agent_id),
            ]),
          ).pipe(
            Stream.runCollect,
            Effect.map((agents) => Array.from(agents)),
          ),
          agentsPage,
          events: (id, options = {}) =>
            read(
              Remote.listSubagentEvents({
                ...agent(id),
                after: options.after,
                limit: options.limit,
                ...(options.subtree ? { subtree: "1" } : {}),
              }),
            ),
          sendUserMessage: (id, message, priority) =>
            Remote.sendSubagentMessage({ ...agent(id), message, priority }).pipe(
              call,
              Effect.map((receipt) => receipt as Contracts.MessageReceipt),
            ),
          sideQuestion: (id, question) =>
            Remote.askSubagentSideQuestion({ ...agent(id), question }).pipe(
              call,
              Effect.map((answer) => answer as Contracts.SideAnswer),
            ),
          setBudget: (id, budget_usd) =>
            Remote.setSubagentBudget({ ...agent(id), budget_usd }).pipe(
              call,
              Effect.map((r) => r.agent as Contracts.AgentSummary),
            ),
          interrupt: (id) =>
            Remote.interruptSubagent(agent(id)).pipe(
              call,
              Effect.map((r) => r.agents as ReadonlyArray<Contracts.AgentSummary>),
            ),
          close: (id) =>
            Remote.closeSubagent(agent(id)).pipe(
              call,
              Effect.map((r) => r.agents as ReadonlyArray<Contracts.AgentSummary>),
            ),
        };
      };

      const submit = (
        key: string,
        text: string,
        given?: SendWith,
        delivery: "send" | "steer" | "prompt" = "send",
      ) =>
        Effect.gen(function* () {
          const id = given?.requestId;
          // The runner trims an ID and reads a turn back by its path, so it would run
          // the turn of one of these and never find it.
          if (id !== undefined && (id !== id.trim() || /^\.{0,2}$/.test(id)))
            return yield* unusableRequestId(id);
          const as = given?.["~as"];
          const actor = as && (yield* acting(key, as));
          if (!as) yield* started(key);
          const chosen = yield* Effect.provideService(
            select(key, given?.model),
            Generation,
            actor ?? (yield* Generation),
          );
          // The message is for the session just asked, and not for one that takes its key.
          return yield* Effect.provideService(
            admit(key, text, chosen, given, delivery),
            Generation,
            chosen.generation,
          );
        });

      const admit = (
        key: string,
        text: string,
        { model, bound, implicit }: Selected,
        given: SendOptions | undefined,
        delivery: "send" | "steer" | "prompt",
      ) =>
        Effect.gen(function* () {
          // Nanocode binds a session to the model of its first turn.
          if (given?.model && model !== (yield* validate(given.model)))
            return yield* harnessError(
              new ModelUnavailable({
                model: given.model.modelName,
                detail: "Choose a new session key to change the Nanocode model",
              }),
            );
          const requestId = given?.requestId ?? SecureRandom.uuidV4Unsafe();
          // The SDK gives a steer and a turn of one ID separate identities, and forgets both in
          // time, so the session's own log says whether a steer was sent before.
          const sent = snapshot(key, { take: 0 }, true).pipe(Effect.map(({ log }) => log));
          const log = delivery === "steer" ? yield* sent : undefined;
          if (log?.knows(requestId)) return pending(requestId);
          // The session object refuses it if that turn has ended by the time it arrives.
          const steer = log?.active !== undefined;
          const body = {
            ...(bound ? {} : first),
            ...turn,
            ...(implicit ? {} : { model }),
            prompt: text,
            request_id: requestId,
            ...(steer ? { steer: true } : {}),
          };
          const session = nameOf(key);
          // A steer the runner rejects is sent again as an ordinary turn, with the same retries.
          const send = (input: TurnInput) =>
            Retry.retryTransient(
              remote(Remote.createTurn({ session, ...input })).pipe(Effect.flatMap(decodeReport)),
            );
          return yield* (
            delivery === "prompt" ? Retry.retryTransient(promptTurn(session, body)) : send(body)
          ).pipe(
            // The turn it was for has ended. An earlier attempt can have reached that turn.
            Effect.catchTag(
              "SteeringUnavailable",
              Effect.fnUntraced(function* (error) {
                if (!steer) return yield* error;
                if ((yield* sent).knows(requestId)) return pending(requestId);
                return yield* send({ ...body, steer: false });
              }),
            ),
            Effect.mapError(remoteFailure),
          );
        });

      const replyOf = (report: TurnReport): Effect.Effect<Reply, HarnessError> => {
        if (report.status === "completed") return Effect.succeed({ text: answerOf(report) ?? "" });
        const detail =
          typeof report.error === "string" ? report.error : JSON.stringify(report.error ?? null);
        return Effect.fail(
          new HarnessError({ message: `Turn ${report.request_id} ${report.status}: ${detail}` }),
        );
      };

      const session = (key: string): Session & ManagesSubagents => ({
        [SubagentsTypeId]: children(key),
        send: (text, given) => Effect.asVoid(submit(key, text, given)),
        steer: (text, given) => Effect.asVoid(submit(key, text, given, "steer")),
        prompt: (text, given) =>
          submit(key, text, given, "prompt").pipe(
            Effect.flatMap(replyOf),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () => Effect.fail(new HarnessError({ message: "Nanocode prompt timed out" })),
            }),
          ),
        withdraw: () => Effect.fail(unsupported("withdraw")),
        interrupt: Effect.gen(function* () {
          const { log, generation } = yield* snapshot(key);
          if (!log.active) return;
          const turn = { session: nameOf(key), request_id: log.active };
          yield* Effect.gen(function* () {
            const current = yield* remote(Remote.getTurn(turn));
            if (!unfinished.has(current.status)) return;
            yield* remote(Remote.cancelTurn(turn));
            // The runner reports the turn until it let go of it. It can't take the next message
            // before that: Cloudflare ends the request that joins one being stopped.
            yield* Retry.retryTransient(remote(Remote.getTurn(turn))).pipe(
              Effect.repeat({
                while: (report) => unfinished.has(report.status),
                schedule: Schedule.spaced("50 millis"),
              }),
              Effect.timeoutOption("5 seconds"),
            );
          }).pipe(Effect.mapError(remoteFailure), Effect.provideService(Generation, generation));
        }),
        status: Effect.gen(function* () {
          const { log, generation } = yield* snapshot(key);
          end(log, yield* Effect.provideService(givenUp(key, log), Generation, generation));
          return log.state();
        }),
        state: (declared) => {
          // One store per operation: an update reads and then writes, and must not
          // write to a session that has since taken the key.
          const store = Effect.map(Ref.make<string | undefined>(undefined), (held) =>
            stateStore((action) =>
              Ref.get(held).pipe(
                Effect.flatMap((generation) =>
                  Effect.provideService(state(key, action), Generation, generation),
                ),
                Effect.tap((answer) => Ref.set(held, answer.generation)),
                Effect.map((answer) => answer.result),
                Effect.orDie,
              ),
            ),
          );
          const value = stateIn(declared, store);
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
              const opened = yield* snapshotAfter(key, after);
              if (opened.absent) return yield* unstarted;
              const { generation } = opened;
              let { log, feed } = opened;
              end(log, yield* Effect.provideService(givenUp(key, log), Generation, generation));
              const initial: SessionEvent[] = [log.status()];
              for (const entry of opened.entries) initial.push({ type: "item", ...entry });
              initial.push(log.draft());

              // The feed can miss what a runner published as it or the session object restarted.
              // Read what the session holds, and go on from there if that is more.
              const check = Effect.gen(function* () {
                const from = log.ordinal;
                const next = yield* snapshotAfter(key, from);
                const ahead =
                  !next.log.partial &&
                  (next.log.ordinal > from ||
                    (next.log.ordinal === from && next.log.active !== log.active));
                const lost = yield* givenUp(key, ahead ? next.log : log);
                return { from, next, ahead, lost };
              });
              const caughtUp = ({ from, next, ahead, lost }: Effect.Success<typeof check>) => {
                // The feed went on meanwhile, so sending these items would repeat some.
                // A later check finds what is still missing.
                if (log.ordinal !== from) return ahead ? [] : end(log, lost);
                const restarted = next.feed.id !== feed.id;
                if (!ahead) {
                  // What this stream delivered came from the object that restarted.
                  if (restarted)
                    feed = { id: next.feed.id, seq: delivered === reading ? feed.seq : 0 };
                  return end(log, lost);
                }
                if (!restarted && next.feed.seq < feed.seq) return [];
                ({ log, feed } = next);
                const ended = end(log, lost);
                const items = next.entries.map((entry): SessionEvent => ({
                  type: "item",
                  ...entry,
                }));
                return [...items, log.status(), log.draft(), ...ended];
              };
              /** The stream being read, and the last one that delivered an event. */
              let reading = 0;
              let delivered = 0;
              const reopen = yield* Queue.unbounded<void>();
              const live = Stream.concat(Stream.succeed(undefined), Stream.fromQueue(reopen)).pipe(
                Stream.switchMap(() => {
                  const source = ++reading;
                  return follow(key, feed.seq).pipe(
                    Stream.map((update) => ({ ...update, source })),
                  );
                }),
              );
              const checks = Stream.fromEffect(Effect.sleep("30 seconds")).pipe(
                Stream.filter(() => log.state().status === "working"),
                Stream.mapEffect(() => check),
                Stream.forever,
              );
              // One step takes both in turn, so what a check found is sent before what follows it.
              const following = Stream.merge(live, checks).pipe(
                Stream.map((update): SessionEvent[] => {
                  if ("next" in update) {
                    const before = feed;
                    const updates = caughtUp(update);
                    // The SDK sends nothing more on a stream that fell behind the events it keeps,
                    // and sends the draft from its start only on a new one.
                    if (feed !== before) {
                      reading++;
                      Queue.offerUnsafe(reopen, undefined);
                    }
                    return updates;
                  }
                  const { event, live, source } = update;
                  if (source !== reading) return [];
                  if (live) return log.accept(event, true);
                  if (event.seq <= feed.seq) return [];
                  delivered = source;
                  feed = { ...feed, seq: event.seq };
                  return log.accept(event);
                }),
                Stream.flatMap(Stream.fromIterable),
              );
              let first = true;
              const updates = Stream.suspend(() => {
                reading++;
                if (!first)
                  return check.pipe(
                    Effect.map(caughtUp),
                    Stream.fromIterableEffect,
                    Stream.concat(following),
                  );
                first = false;
                return following;
              });
              let attempt = 0;
              let reached = "";
              return Stream.concat(
                Stream.fromArray(initial),
                updates.pipe(
                  Stream.filter((update) => update.type !== "item" || update.seq > after),
                  // Reconnect while the session goes on between failures, within Retry.retries otherwise.
                  Stream.retry(
                    Schedule.forever.pipe(
                      Schedule.while(({ input }: { input: HarnessError }) => {
                        if (
                          input.cause instanceof AuthorizationError ||
                          input.cause instanceof SessionDeleted
                        )
                          return false;
                        const now = feed.seq + ":" + log.ordinal;
                        if (reached !== now) {
                          reached = now;
                          attempt = 0;
                        }
                        return ++attempt <= Retry.retries;
                      }),
                      Schedule.modifyDelay(() => Effect.succeed(Retry.backoff(attempt))),
                    ),
                  ),
                  Stream.provideService(Generation, generation),
                ),
              );
            }),
          ),
        serve: (request, given) =>
          serveSession(
            session(key),
            request,
            given,
            // A custom Split has no generations, and a snapshot of it reads its whole log.
            options.models
              ? Effect.flatMap(snapshot(key), ({ absent, generation }) =>
                  absent ? unstarted : Effect.succeed(generation),
                )
              : Effect.succeed(undefined),
          ),
      });

      const service: ProcessService<As> = {
        "~exists": options.models
          ? (key) =>
              Effect.gen(function* () {
                const response = yield* runner.read(nameOf(key), "exists");
                // One that must act as someone and was never started.
                if (response.status === 412) return false;
                if (response.status !== 200) return yield* refused(response.status, response.text);
                return response.json.exists === true;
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
            const captured = given?.["~as"] ?? (yield* captureAs(context!));
            if (keys.some((k) => !Object.hasOwn(captured, k))) return yield* refused(403, "");
            const actor = Object.fromEntries(keys.map((k) => [k, captured[k]]));
            const response = yield* runner.start(nameOf(key), { actor, model });
            if (response.status !== 204) return yield* refused(response.status, response.text);
          }),
        get: session,
        delete: (key) =>
          options.deleteSessions
            ? Effect.flatMap(runner.remove(nameOf(key)), (answer) =>
                answer.status >= 200 && answer.status < 300
                  ? Effect.void
                  : Effect.fail(refused(answer.status, answer.text)),
              )
            : Effect.fail(unsupported("delete without deleteSessions enabled")),
      };
      return service;
    }),
  );
