import type * as environments from "@distilled.cloud/anthropic/unstable/beta_environments";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Config from "effect/Config";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type * as Stream from "effect/Stream";
import type { Environment } from "./Environment.ts";

/** One unit of work: a session waiting for a worker to run it. */
export type Work = environments.BetaSelfHostedWork;
/** How many units of work an environment has waiting and running. */
export type WorkQueueStats = environments.BetaSelfHostedWorkQueueStats;

/** How a worker authenticates to the queue. */
export interface PollWorkProps {
  /**
   * The environment key (`sk-ant-oat01-…`): what a worker authenticates to
   * its queue with. Generate it in the Console, on the environment's page;
   * the API cannot create one. It is read at deploy and bound into the host
   * as a secret. Without it, `poll`, `acknowledge`, `heartbeat` and `list`
   * fail with `EnvironmentKeyRequired`.
   */
  environmentKey?: Redacted.Redacted<string> | Config.Config<Redacted.Redacted<string>>;
}

/** How to wait for work. */
export interface PollWorkOptions {
  /**
   * How long the request waits for work before answering with none, in
   * milliseconds.
   * @default the API answers at once
   */
  blockMs?: number;
  /**
   * Also take work another worker claimed but has not heartbeated for this
   * long, in milliseconds.
   */
  reclaimOlderThanMs?: number;
  /** A name for this worker, recorded on the work it takes. */
  workerId?: string;
}

/** Take work from a self-hosted environment's queue and report on it. */
export interface WorkQueueClient {
  /** The next unit of work, or `undefined` when the queue is empty. */
  poll(
    options?: PollWorkOptions,
  ): Effect.Effect<Work | undefined, environments.PollWorkError, RuntimeContext>;
  /** Tells the queue this worker has started the work, so no other worker takes it. */
  acknowledge(
    workId: string,
  ): Effect.Effect<Work, environments.AcknowledgeWorkError, RuntimeContext>;
  /**
   * Extends this worker's lease on the work. Send one well inside each
   * lease; work with no heartbeat is handed to another worker.
   */
  heartbeat(
    workId: string,
    options?: { desiredTtlSeconds?: number; expectedLastHeartbeat?: string },
  ): Effect.Effect<
    environments.BetaSelfHostedWorkHeartbeatResponse,
    environments.RecordHeartbeatError,
    RuntimeContext
  >;
  /** Marks the work stopped. `force` stops it without waiting for the worker. */
  stop(
    workId: string,
    options?: { force?: boolean },
  ): Effect.Effect<Work, environments.StopWorkError, RuntimeContext>;
  /** Sets metadata on the work: keys you pass merge in, and a `null` value removes one. */
  update(
    workId: string,
    metadata: Record<string, string | null>,
  ): Effect.Effect<Work, environments.UpdateWorkError, RuntimeContext>;
  /** The unit of work with this id, or `undefined`. */
  get(workId: string): Effect.Effect<Work | undefined, environments.GetWorkError, RuntimeContext>;
  /** The environment's work, read page by page as the stream is pulled. */
  list(): Stream.Stream<Work, environments.ListWorkError, RuntimeContext>;
  /** How much work is waiting and running. */
  stats(): Effect.Effect<WorkQueueStats, environments.GetEnvironmentStatsError, RuntimeContext>;
}

/**
 * Run a self-hosted {@link Environment}'s sessions on your own compute.
 * Sessions started in a self-hosted environment queue as work; your worker
 * polls the queue, runs each session's tools, and heartbeats while it does.
 *
 * Declare the environment with `type: "self_hosted"`. The
 * worker takes a unit of work, acknowledges it, heartbeats inside every
 * lease, and stops it when the session ends.
 * @see https://platform.claude.com/docs/en/managed-agents/self-hosted-environments
 *
 * A worker authenticates with the environment's own key, not a Claude API
 * key. The key is made in the Console only, so it is a secret you hand the
 * stack; `stats`, `get`, `update` and `stop` use the stack's API key, bound
 * into the host as a secret.
 *
 * ### Taking work
 * **Example:** Poll, acknowledge and heartbeat
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const queue = yield* Anthropic.PollWork(Fleet, {
 *       environmentKey: Config.Redacted("ANTHROPIC_ENVIRONMENT_KEY"),
 *     });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const work = yield* queue.poll({ blockMs: 20_000, workerId: "worker-1" });
 *         if (work !== undefined) {
 *           yield* queue.acknowledge(work.id);
 *           yield* queue.heartbeat(work.id, { desiredTtlSeconds: 60 });
 *         }
 *         return yield* HttpServerResponse.json({ work: work?.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.PollWorkHttp)),
 * ) {}
 * ```
 *
 * ### Watching the queue
 * **Example:** Scale workers on queue depth
 * ```typescript
 * const stats = yield* queue.stats();
 * ```
 *
 * @binding
 * @product Environment
 */
export interface PollWork extends Binding.Service<
  PollWork,
  "Anthropic.PollWork",
  (environment: Environment, props?: PollWorkProps) => Effect.Effect<WorkQueueClient>
> {}

export const PollWork = Binding.Service<PollWork>("Anthropic.PollWork");
