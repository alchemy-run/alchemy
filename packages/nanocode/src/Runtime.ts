import { HarnessError } from "@alchemy.run/ai/Harness";
import type { Callbacks } from "alchemy/Callback";
import { messageOf } from "alchemy/Util/error";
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
    /** Take over every session a harness keeps here, on a database that others can write to. */
    readonly harness?: () => Promise<Contracts.SqlHost>;
    /** Names this storage's rows in a database that it shares. */
    readonly prefix?: string;
    readonly callbacks?: Layer.Layer<Callbacks>;
    readonly waitUntil?: (work: Promise<void>) => void;
  }
>()("Nanocode.Storage") {}

export const sqlHost = ({ sql }: Storage["Service"]) =>
  Effect.isEffect(sql) ? sql : Effect.succeed(sql);

export const failure = (cause: unknown) =>
  new HarnessError({
    message: messageOf(cause),
    cause,
  });

/**
 * Open a native Nanocode session until the current Effect scope closes.
 * Reuse the same scope and session_id to resume a stored session.
 * Supply model dispatch and authentication in options.dispatch.
 *
 * ### Opening a session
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
      try: () => AgentRuntime.instantiate(storage.module(), sql, host),
      catch: failure,
    }),
    // A runtime that another writer fenced off cannot shut down cleanly, and has nothing to save.
    (agent) =>
      Effect.ignore(
        Effect.tryPromise(() => agent.dispose()),
        { log: "Debug" },
      ),
  );
  const session_id = (storage.prefix ?? "") + config.session_id;
  yield* Effect.tryPromise({
    try: () => agent.open({ ...config, session_id }, options),
    catch: failure,
  });
  return agent;
});

/** Effect operations for an open native session. Keep the runtime in its opening scope. */
export function controls(runtime: AgentRuntime.AgentRuntime) {
  const call =
    <Args extends unknown[], A>(method: (...args: Args) => Promise<A>) =>
    (...args: Args) =>
      Effect.tryPromise({ try: () => method(...args), catch: failure });
  return {
    submit: call(runtime.submit.bind(runtime)),
    drive: call(runtime.drive.bind(runtime)),
    attach: call(runtime.attach.bind(runtime)),
    detach: call(runtime.detach.bind(runtime)),
    pending: call(runtime.pending.bind(runtime)),
    replaceQueued: call(runtime.replaceQueued.bind(runtime)),
    snapshot: call(runtime.snapshot.bind(runtime)),
    exportBranch: call(runtime.exportBranch.bind(runtime)),
    exportPage: call(runtime.exportPage.bind(runtime)),
    importBranch: call(runtime.importBranch.bind(runtime)),
    importPage: call(runtime.importPage.bind(runtime)),
    publishBranch: call(runtime.publishBranch.bind(runtime)),
    settings: call(runtime.settings.bind(runtime)),
    preconnect: call(runtime.preconnect.bind(runtime))(),
    compact: call(runtime.compact.bind(runtime))(),
    sideQuestion: (question: string) => call(runtime.sideQuestion.bind(runtime))({ question }),
    setThinking: call(runtime.setThinking.bind(runtime)),
  };
}
