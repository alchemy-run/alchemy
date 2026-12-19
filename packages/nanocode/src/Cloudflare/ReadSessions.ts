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
} from "../internal/sessionsClient.ts";

/**
 * The read operations of `@distilled.cloud/nanocode`, with their inputs,
 * outputs and typed errors: sessions, turns, the event log, workspace files,
 * blobs, hands and subagents.
 */
export interface ReadSessionsClient extends Bound<typeof readOperations> {}

/**
 * Read the sessions of a Nanocode Agent from another Worker, a Lambda or any
 * other host.
 *
 * Bind the Agent's runner Worker and the bearer token its `authenticate`
 * accepts: the Agent's `token`, or a token your `authority` issued, which may
 * be read-only. The client exposes only the requests a read-only token may
 * send. Use {@link ReadWriteSessions} to submit turns or manage subagents.
 *
 * `ReadSessionsBinding` calls the runner over a service binding, so the
 * runner needs no public URL. `ReadSessionsHttp` calls the runner's `url` and
 * works from any host; enable `workersDev` or set a `domain` on the Agent.
 * The runner accepts only bearer tokens, so the host keeps the token as a
 * secret.
 *
 * ### Reading a Session
 * **Example:** Read a turn and its events from a Worker
 * ```typescript
 * import * as Nanocode from "@alchemy.run/nanocode/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Config from "effect/Config";
 *
 * Effect.gen(function* () {
 *   const sessions = yield* Nanocode.ReadSessions(
 *     Cloudflare.Worker.ref("Assistant"),
 *     yield* Config.Redacted("ASSISTANT_TOKEN"),
 *   );
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const turn = yield* sessions.getTurn({ session: "demo", requestId: "first" });
 *       const page = yield* sessions.listEvents({ session: "demo" });
 *       return yield* HttpServerResponse.json({ status: turn.status, events: page.events });
 *     }),
 *   };
 * }).pipe(Effect.provide(Nanocode.ReadSessionsBinding));
 * ```
 *
 * **Example:** Follow the live event stream
 * ```typescript
 * const frames = yield* sessions.streamEvents({ session: "demo", after: cursor });
 * yield* Stream.runForEach(frames, (frame) => Effect.log(frame.event));
 * ```
 *
 * ### Calling from Any Host
 * **Example:** Read over the runner's public URL
 * ```typescript
 * const sessions = yield* Nanocode.ReadSessions(runner, token).pipe(
 *   Effect.provide(Nanocode.ReadSessionsHttp),
 * );
 * ```
 *
 * @binding
 * @product Nanocode
 */
export interface ReadSessions extends Binding.Service<
  ReadSessions,
  "Nanocode.ReadSessions",
  (runner: Worker, token: Redacted.Redacted<string>) => Effect.Effect<ReadSessionsClient>
> {}

export const ReadSessions = Binding.Service<ReadSessions>("Nanocode.ReadSessions");

/**
 * Bind the runner as a service of the host Worker.
 *
 * @layer
 * @provides Nanocode.ReadSessions
 */
export const ReadSessionsBinding = Layer.effect(
  ReadSessions,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;
    return Effect.fn(function* (runner: Worker, token: Redacted.Redacted<string>) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* bindRunner(host, runner);
      return bind(readOperations, yield* serviceBinding(env, runner, token));
    });
  }),
);

/**
 * Call the runner's public URL from any host.
 *
 * @layer
 * @provides Nanocode.ReadSessions
 */
export const ReadSessionsHttp = Layer.succeed(
  ReadSessions,
  Effect.fn(function* (runner: Worker, token: Redacted.Redacted<string>) {
    return bind(readOperations, yield* publicUrl(runner, token));
  }),
);
