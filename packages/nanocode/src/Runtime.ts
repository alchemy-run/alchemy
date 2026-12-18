import { HarnessError } from "@alchemy.run/ai/Harness";
import type { Callbacks } from "alchemy/Callback";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { AgentRuntime, type Contracts } from "nanocode-ts";

/** The Nanocode module source and the SQL database that holds its GateLog. */
export class Storage extends Context.Service<
  Storage,
  {
    readonly module: () => Parameters<typeof AgentRuntime.instantiate>[0];
    readonly sql: Contracts.SqlHost | Effect.Effect<Contracts.SqlHost>;
    readonly harness?: () => Promise<{
      sql: Contracts.SqlHost;
      gates: Contracts.GateShardHost;
      prefix: string;
    }>;
    readonly gates?: Contracts.GateShardHost;
    readonly callbacks?: Layer.Layer<Callbacks>;
    readonly waitUntil?: (work: Promise<void>) => void;
  }
>()("Nanocode.Storage") {}

export const sqlHost = ({ sql }: Storage["Service"]) =>
  Effect.isEffect(sql) ? sql : Effect.succeed(sql);

export const failure = (cause: unknown) =>
  new HarnessError({
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

/**
 * Open a native Nanocode session until the current Effect scope closes.
 * Reuse the same scope and session_id to resume a stored session.
 * Supply model dispatch and authentication in options.dispatch.
 *
 * **Example:** Read the first page without driving pending turns
 * ```ts
 * const runtime = yield* open(config, options, host)
 * const page = yield* Effect.tryPromise(() => runtime.page(config.scope, 0, 100))
 * ```
 */
export const open: (
  config: Contracts.AgentConfiguration,
  options: Contracts.RuntimeOptions,
  host?: Contracts.HostOptions,
) => Effect.Effect<AgentRuntime.AgentRuntime, HarnessError, Storage | Scope.Scope> = Effect.fn(
  "Nanocode.open",
)(function* (config, options, host = {}) {
  const storage = yield* Storage;
  const sql = yield* sqlHost(storage);
  const agent = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        AgentRuntime.instantiate(
          storage.module(),
          sql,
          storage.gates ? { ...host, gate_shard: storage.gates, log_model_boundaries: true } : host,
        ),
      catch: failure,
    }),
    (agent) => Effect.promise(() => agent.dispose()),
  );
  yield* Effect.tryPromise({ try: () => agent.open(config, options), catch: failure });
  return agent;
});

/** Effect operations for an open native session. Keep the runtime in its opening scope. */
export function controls(runtime: AgentRuntime.AgentRuntime) {
  return {
    compact: Effect.tryPromise({ try: () => runtime.compact(), catch: failure }),
    sideQuestion: (question: string) =>
      Effect.tryPromise({ try: () => runtime.sideQuestion({ question }), catch: failure }),
    setThinking: (level: Contracts.Thinking) =>
      Effect.tryPromise({ try: () => runtime.setThinking(level), catch: failure }),
  };
}
