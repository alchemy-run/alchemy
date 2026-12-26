import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Remote from "@distilled.cloud/nanocode";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { ConfigError } from "effect/Config";
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as Layer from "effect/Layer";
import type { AuthorizationError } from "../Errors.ts";
import {
  type AttachHand,
  bind,
  bindRunner,
  type Bound,
  publicUrl,
  readOperations,
  type SessionsCredential,
  serviceBinding,
  type WriteOperations,
  writeOperations,
} from "../internal/sessionsClient.ts";
import type { ReadSessionsClient } from "./ReadSessions.ts";

const operations = { ...readOperations, ...writeOperations };
const reads = Object.keys(readOperations);

/**
 * Every session operation of `@distilled.cloud/nanocode`, with its inputs,
 * outputs and typed errors: the reads of {@link ReadSessionsClient}, plus
 * turns, cancellation, warming, side questions, uploads, hands and
 * subagent messages, budgets, interrupts and closes.
 */
export interface ReadWriteSessionsClient
  extends ReadSessionsClient, Bound<WriteOperations, AuthorizationError> {
  /**
   * Open a hand's WebSocket with the token `createHandToken` returned. The runner
   * authenticates the hand token, not this client's bearer. The result is the
   * runner's raw upgrade response: its `webSocket` is yours to accept and
   * close. Only `ReadWriteSessionsBinding` can forward the upgrade. Over
   * `ReadWriteSessionsHttp` it fails: connect the hand to the runner's public
   * URL with the SDK's `Hand.connect` and the token instead.
   */
  readonly attachHand: (
    hand: AttachHand,
  ) => Effect.Effect<
    Response,
    HttpClientError.HttpClientError | Remote.ConfigError,
    RuntimeContext
  >;
}

/**
 * Operate the sessions of a Nanocode Agent from another Worker, a Lambda or
 * any other host.
 *
 * Bind the Agent's runner Worker and the bearer token its `authenticate`
 * accepts: the Agent's `token`, or a token your `authority` issued. Pass
 * `{ credential }` instead to read the current caller's token on every call.
 * The runner checks the token on every request and refuses a read-only
 * token's writes. Reads are sent again while the runner is busy, after its
 * `retry-after`; writes are never resent.
 *
 * Retry a prompt with the same `request_id`: the runner runs it once. A
 * `RunnerLeaseMoved` failure allows that retry, and `SteeringUnavailable` means
 * no running turn takes a `steer: true` message, so submit it as a new turn.
 *
 * `ReadWriteSessionsBinding` calls the runner over a service binding, so the
 * runner needs no public URL. `ReadWriteSessionsHttp` calls the runner's
 * `url` and works from any host; enable `workersDev` or set a `domain` on the
 * Agent.
 *
 * ### Submitting a Turn
 * **Example:** Submit a turn from a Worker
 * ```typescript
 * import * as Nanocode from "@alchemy.run/nanocode/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Config from "effect/Config";
 *
 * Effect.gen(function* () {
 *   const sessions = yield* Nanocode.ReadWriteSessions(
 *     Cloudflare.Worker.ref("Assistant"),
 *     yield* Config.Redacted("ASSISTANT_TOKEN"),
 *   );
 *   return {
 *     fetch: Effect.gen(function* () {
 *       // Answers once the turn is accepted, before it has run.
 *       const { status } = yield* sessions.createTurn({
 *         session: "demo",
 *         request_id: "first",
 *         prompt: "Summarize the README",
 *         provider: "claude",
 *         model: "claude-haiku-5-5",
 *       });
 *       return yield* HttpServerResponse.json({ status });
 *     }),
 *   };
 * }).pipe(Effect.provide(Nanocode.ReadWriteSessionsBinding));
 * ```
 *
 * **Example:** Wait for the turn's report
 * ```typescript
 * const report = yield* sessions.getTurn({ session: "demo", request_id: "first" }).pipe(
 *   Effect.repeat({
 *     while: ({ status }) => ["queued", "running", "waiting"].includes(status),
 *     schedule: Schedule.spaced("3 seconds"),
 *     times: 10,
 *   }),
 * );
 * ```
 *
 * **Example:** Stream a turn's events as it runs
 * ```typescript
 * yield* sessions
 *   .streamTurn({
 *     session: "demo",
 *     accept: "text/event-stream",
 *     request_id: "second",
 *     prompt: "Keep going",
 *   })
 *   .pipe(Stream.runForEach((frame) => Effect.log(frame.event)));
 * ```
 *
 * ### Attaching a Hand
 * **Example:** Mint a hand token and hand its socket to a browser
 * ```typescript
 * const { token } = yield* sessions.createHandToken({ session: "demo" });
 * const upgrade = yield* sessions.attachHand({ session: "demo", name: "laptop", token });
 * return HttpServerResponse.raw(upgrade, { status: upgrade.status });
 * ```
 *
 * ### Managing Subagents
 * **Example:** Message a child and cap its spend
 * ```typescript
 * const { agents } = yield* sessions.listSubagents({ session: "demo" });
 * for (const agent of agents.filter((agent) => agent.can_manage)) {
 *   const child = { session: "demo", agent_id: agent.agent_id };
 *   yield* sessions.sendSubagentMessage({ ...child, message: "Wrap up", priority: "urgent" });
 *   yield* sessions.setSubagentBudget({ ...child, budget_usd: 2 });
 * }
 * ```
 *
 * @binding
 * @product Nanocode
 */
export interface ReadWriteSessions extends Binding.Service<
  ReadWriteSessions,
  "Nanocode.ReadWriteSessions",
  (runner: Worker, token: SessionsCredential) => Effect.Effect<ReadWriteSessionsClient, ConfigError>
> {}

export const ReadWriteSessions = Binding.Service<ReadWriteSessions>("Nanocode.ReadWriteSessions");

/**
 * Bind the runner as a service of the host Worker.
 *
 * @layer
 * @provides Nanocode.ReadWriteSessions
 * @peer @alchemy.run/cloudflare
 */
export const ReadWriteSessionsBinding = Layer.effect(
  ReadWriteSessions,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;
    return Effect.fn(function* (runner: Worker, token: SessionsCredential) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* bindRunner(host, runner);
      const { call, stream, attachHand } = yield* serviceBinding(env, runner, token);
      return { ...bind(operations, call, stream, reads), attachHand };
    });
  }),
);

/**
 * Call the runner's public URL from any host.
 *
 * @layer
 * @provides Nanocode.ReadWriteSessions
 * @peer @alchemy.run/cloudflare
 */
export const ReadWriteSessionsHttp = Layer.succeed(
  ReadWriteSessions,
  Effect.fn(function* (runner: Worker, token: SessionsCredential) {
    const { call, stream } = yield* publicUrl(runner, token);
    return {
      ...bind(operations, call, stream, reads),
      attachHand: () =>
        Effect.fail(
          new Remote.ConfigError({
            message:
              "attachHand needs ReadWriteSessionsBinding. Connect the hand to the runner's public URL with Hand.connect and the token createHandToken returned.",
          }),
        ),
    };
  }),
);
