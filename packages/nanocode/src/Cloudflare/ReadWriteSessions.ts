import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Binding from "alchemy/Binding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import {
  bind,
  bindRunner,
  type Bound,
  publicUrl,
  readOperations,
  serviceBinding,
  writeOperations,
} from "../internal/sessionsClient.ts";
import type { ReadSessionsClient } from "./ReadSessions.ts";

const operations = { ...readOperations, ...writeOperations };

/**
 * Every session operation of `@distilled.cloud/nanocode`, with its inputs,
 * outputs and typed errors: the reads of {@link ReadSessionsClient}, plus
 * turns, cancellation, warming, side questions, uploads, hand tokens and
 * subagent messages, budgets, interrupts and closes.
 */
export interface ReadWriteSessionsClient
  extends ReadSessionsClient, Bound<typeof writeOperations> {}

/**
 * Operate the sessions of a Nanocode Agent from another Worker, a Lambda or
 * any other host.
 *
 * Bind the Agent's runner Worker and the bearer token its `authenticate`
 * accepts: the Agent's `token`, or a token your `authority` issued. The runner
 * checks the token on every request and refuses a read-only token's writes.
 *
 * Retry a submission with the same `request_id`: the runner runs it once. A
 * `RunnerLeaseMoved` failure allows that retry, and `SteeringUnavailable` means
 * no running turn takes a `steer: true` message, so submit it as a new turn.
 *
 * `ReadWriteSessionsBinding` calls the runner over a service binding, so the
 * runner needs no public URL. `ReadWriteSessionsHttp` calls the runner's
 * `url` and works from any host; enable `workersDev` or set a `domain` on the
 * Agent.
 *
 * ### Submitting a Turn
 * **Example:** Submit a turn from a Worker and wait for its report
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
 *       const report = yield* sessions.createTurn({
 *         session: "demo",
 *         body: {
 *           request_id: "first",
 *           prompt: "Summarize the README",
 *           provider: "claude",
 *           model: "claude-haiku-5-5",
 *         },
 *       });
 *       return yield* HttpServerResponse.json(report);
 *     }),
 *   };
 * }).pipe(Effect.provide(Nanocode.ReadWriteSessionsBinding));
 * ```
 *
 * **Example:** Stream a turn's events as it runs
 * ```typescript
 * const frames = yield* sessions.streamTurn({ session: "demo", body });
 * yield* Stream.runForEach(frames, (frame) => Effect.log(frame.event));
 * ```
 *
 * ### Managing Subagents
 * **Example:** Message a child and cap its spend
 * ```typescript
 * const { agents } = yield* sessions.listSubagents({ session: "demo" });
 * for (const agent of agents.filter((agent) => agent.can_manage)) {
 *   const child = { session: "demo", agentId: agent.agent_id };
 *   yield* sessions.sendSubagentMessage({ ...child, message: "Wrap up", priority: "urgent" });
 *   yield* sessions.setSubagentBudget({ ...child, budgetUsd: 2 });
 * }
 * ```
 *
 * @binding
 * @product Nanocode
 */
export interface ReadWriteSessions extends Binding.Service<
  ReadWriteSessions,
  "Nanocode.ReadWriteSessions",
  (runner: Worker, token: Redacted.Redacted<string>) => Effect.Effect<ReadWriteSessionsClient>
> {}

export const ReadWriteSessions = Binding.Service<ReadWriteSessions>("Nanocode.ReadWriteSessions");

/**
 * Bind the runner as a service of the host Worker.
 *
 * @layer
 * @provides Nanocode.ReadWriteSessions
 */
export const ReadWriteSessionsBinding = Layer.effect(
  ReadWriteSessions,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;
    return Effect.fn(function* (runner: Worker, token: Redacted.Redacted<string>) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* bindRunner(host, runner);
      return bind(operations, yield* serviceBinding(env, runner, token));
    });
  }),
);

/**
 * Call the runner's public URL from any host.
 *
 * @layer
 * @provides Nanocode.ReadWriteSessions
 */
export const ReadWriteSessionsHttp = Layer.succeed(
  ReadWriteSessions,
  Effect.fn(function* (runner: Worker, token: Redacted.Redacted<string>) {
    return bind(operations, yield* publicUrl(runner, token));
  }),
);
