import {
  HarnessError,
  type HistoryOptions,
  type Reply,
  type SendOptions,
} from "@alchemy.run/ai/Harness";
import type { ProcessService, ProcessTag, Session } from "@alchemy.run/ai/Process";
import { threadStateOf } from "@alchemy.run/ai/ThreadState";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import { sanitizeKey } from "alchemy/RuntimeContext";
import type * as Config from "effect/Config";
import { SecureRandom } from "effect/crypto";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Contracts } from "nanocode-ts";
import { transcript } from "../internal/history.ts";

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
 * Supports `send`, `prompt`, `history` and `start` without options.
 * A runner lease can outlive its turn, so `steer` queues a new turn like `send`.
 * Every other method fails with a
 * `HarnessError`, and `serve` answers `501`. The runner's own options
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
export const SplitSessions = <Service, Name extends string, R>(
  process: ProcessTag<Service, Name, never>,
  options: SplitSessionsOptions<R>,
) =>
  Layer.effect(
    process,
    Effect.gen(function* () {
      const binding = sanitizeKey(`${process.processName}NanocodeRunner`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const worker = yield* Worker;
        const runner = yield* options.runner;
        yield* worker.bind`${binding}`({
          bindings: [{ type: "service", name: binding, service: runner.workerName }],
        });
      }
      const env = yield* WorkerEnvironment;
      const token =
        globalThis.__ALCHEMY_RUNTIME__ && options.token ? yield* options.token : undefined;
      const timeout = options.timeout ?? "5 minutes";
      const turn = {
        provider: options.provider,
        model: options.model,
        ...options.turn,
        ...(options.instructions === undefined
          ? {}
          : { project_instructions: options.instructions }),
      };

      const fetchRunner = async (
        key: string,
        method: "GET" | "POST",
        path: string,
        signal: AbortSignal,
        body?: unknown,
      ) => {
        const fetcher = (env as Record<string, Fetcher | undefined>)[binding];
        if (!fetcher) throw new Error("Missing service binding " + binding);
        const name = encodeURIComponent(process.processName + "/" + key);
        const response = await fetcher.fetch(
          new Request(`https://runner/sessions/${name}/${path}`, {
            method,
            signal,
            redirect: "manual",
            headers: {
              accept: "application/json",
              ...(body === undefined ? {} : { "content-type": "application/json" }),
              ...(token === undefined ? {} : { authorization: `Bearer ${Redacted.value(token)}` }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        );
        const text = await response.text();
        return { status: response.status, text, json: response.ok ? JSON.parse(text) : undefined };
      };

      const request = (key: string, method: "GET" | "POST", path: string, body?: unknown) =>
        Effect.tryPromise({
          try: (signal) => fetchRunner(key, method, path, signal, body),
          catch: (cause) =>
            new HarnessError({ message: "The Nanocode runner could not be reached", cause }),
        });

      const refused = (status: number, text: string) =>
        new HarnessError({ message: `The Nanocode runner answered ${status}: ${text}` });

      const submit = (key: string, text: string, given?: SendOptions) =>
        Effect.gen(function* () {
          if (given?.model !== undefined)
            return yield* unsupported("a model per message; set `model` on SplitSessions");
          const requestId = given?.requestId ?? SecureRandom.uuidV4Unsafe();
          const body = {
            ...turn,
            prompt: text,
            request_id: requestId,
          };
          const answer = yield* request(key, "POST", "turns", body).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (answer) =>
                answer.status !== 503 &&
                !(answer.status === 409 && answer.text.includes("runner lease moved")),
              times: 4,
            }),
          );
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
          Effect.repeat({
            schedule: Schedule.min([
              Schedule.exponential("500 millis"),
              Schedule.spaced("5 seconds"),
            ]),
            until: (report) => report !== undefined && !unfinished.has(report.status),
          }),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () => Effect.fail(new HarnessError({ message: `Turn ${requestId} timed out` })),
          }),
          Effect.flatMap((report) => replyOf(report!)),
        );

      const session = (key: string): Session => {
        const send: Session["send"] = (text, given) => Effect.asVoid(submit(key, text, given));
        return {
          send,
          steer: send,
          prompt: (text, given) =>
            Effect.flatMap(submit(key, text, given), ({ requestId, report }) =>
              unfinished.has(report.status) ||
              (report.status === "completed" && report.ok?.message === undefined)
                ? settle(key, requestId)
                : replyOf(report),
            ),
          withdraw: () => Effect.fail(unsupported("withdraw")),
          interrupt: Effect.fail(unsupported("interrupt; cancel a turn by its request ID")),
          status: Effect.fail(unsupported("status")),
          state: (declared) => {
            const failed = Effect.fail(unsupported("AI.ThreadState"));
            return threadStateOf<typeof declared.spec.initial, HarnessError>(failed, {
              set: () => failed,
              update: () => failed,
            });
          },
          history: ({ after, take = 50, order }: HistoryOptions = {}) =>
            Effect.tryPromise({
              try: async (signal) => {
                const entries = await transcript(
                  {
                    async page(_, cursor) {
                      const response = await fetchRunner(
                        key,
                        "GET",
                        "events?after=" + cursor,
                        signal,
                      );
                      if (response.status !== 200) throw refused(response.status, response.text);
                      return response.json as Contracts.LogPage;
                    },
                  },
                  key,
                );
                const desc = order === "desc";
                if (desc) entries.reverse();
                const all = entries.filter(
                  ({ seq }) => after === undefined || (desc ? seq < after : seq > after),
                );
                const items = all.slice(0, take);
                return { items, next: all.length > take ? items.at(-1)?.seq : undefined };
              },
              catch: (cause) =>
                new HarnessError({ message: "Unable to read Nanocode events", cause }),
            }),
          events: () => Stream.fail(unsupported("events")),
          serve: () =>
            Effect.succeed(
              HttpServerResponse.text(
                `Nanocode SplitSessions does not serve AI session sockets. Connect to the runner's /sessions/${encodeURIComponent(process.processName + "/" + key)}/socket instead.`,
                { status: 501 },
              ),
            ),
        };
      };

      const service: ProcessService<never> = {
        start: (_key, given) =>
          given?.model === undefined
            ? Effect.void
            : Effect.fail(unsupported("a model per session; set `model` on SplitSessions")),
        get: session,
        delete: () => Effect.fail(unsupported("delete")),
      };
      return service;
    }),
  );
