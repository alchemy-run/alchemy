import { HarnessError } from "@alchemy.run/ai/Harness";
import type { Callbacks } from "alchemy/Callback";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import { AgentRuntime, type Contracts } from "nanocode-ts";

/** The Nanocode module source and the SQL database that holds its GateLog. */
export class Storage extends Context.Service<
  Storage,
  {
    readonly module: () => Parameters<typeof AgentRuntime.instantiate>[0];
    readonly sql: Contracts.SqlHost | Effect.Effect<Contracts.SqlHost>;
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
 * const page = yield* runtime.use(agent => agent.page(config.scope, 0, 100))
 * ```
 */
export const open = Effect.fn("Nanocode.open")(function* (
  config: Contracts.AgentConfiguration,
  options: Contracts.RuntimeOptions,
  host: Contracts.HostOptions = {},
) {
  const storage = yield* Storage;
  const sql = yield* sqlHost(storage);
  const agent = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => AgentRuntime.instantiate(storage.module(), sql, host),
      catch: failure,
    }),
    (agent) => Effect.promise(() => agent.dispose()),
  );
  const use = <A>(call: (agent: AgentRuntime.AgentRuntime) => Promise<A>) =>
    Effect.tryPromise({ try: () => call(agent), catch: failure });
  yield* use((agent) => agent.open(config, options));
  return {
    use,
    submit: (prompt: string, requestId: string, metadata: unknown = {}) =>
      use((agent) => agent.submit(config.scope, { prompt, request_id: requestId, metadata })),
    pending: use((agent) => agent.pending(config.scope)),
    drive: (requestId?: string) => use((agent) => agent.drive(requestId)),
    turn: (requestId: string) => use((agent) => agent.turn(config.scope, requestId)),
    page: (after = 0, limit = 100, options?: Contracts.LogPageOptions) =>
      use((agent) => agent.page(config.scope, after, limit, options)),
    cancel: (requestId: string) => use((agent) => agent.cancel(config.scope, requestId, {})),
    steer: (id: string, prompt: string, into?: string) =>
      use((agent) => agent.steer(id, prompt, into)),
  };
});
