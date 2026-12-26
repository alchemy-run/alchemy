import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Binding from "alchemy/Binding";
import type { ConfigError } from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AuthorizationError } from "../Errors.ts";
import {
  bind,
  bindRunner,
  type Bound,
  publicUrl,
  type ReadOperations,
  readOperations,
  type SessionsCredential,
  serviceBinding,
} from "../internal/sessionsClient.ts";

export type { SessionsCredential };

const reads = Object.keys(readOperations);

/**
 * The read operations of `@distilled.cloud/nanocode`, with their inputs,
 * outputs and typed errors: sessions, turns, the event log, workspace files,
 * blobs, hands and subagents. A call also fails with `AuthorizationError`
 * when a per-request `credential` refuses the current caller.
 */
export interface ReadSessionsClient extends Bound<ReadOperations, AuthorizationError> {}

/**
 * Read the sessions of a Nanocode Agent from another Worker, a Lambda or any
 * other host.
 *
 * Bind the Agent's runner Worker and the bearer token its `authenticate`
 * accepts: the Agent's `token`, or a token your `authority` issued, which may
 * be read-only. To act as whoever is calling your Worker, pass
 * `{ credential }`, an Effect the client runs on every call to read the
 * current caller's token. The client exposes only the requests a read-only
 * token may send. Use {@link ReadWriteSessions} to submit turns or manage
 * subagents.
 *
 * Like the SDK's own client, a read is sent again when the runner answers
 * that it is busy, after the delay its `retry-after` header asks for.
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
 *       const turn = yield* sessions.getTurn({ session: "demo", request_id: "first" });
 *       const page = yield* sessions.listEvents({ session: "demo" });
 *       return yield* HttpServerResponse.json({ status: turn.status, events: page.events });
 *     }),
 *   };
 * }).pipe(Effect.provide(Nanocode.ReadSessionsBinding));
 * ```
 *
 * **Example:** Follow the live event stream
 * ```typescript
 * // The `seq` of the last event this stream sent. `listEvents` counts differently.
 * yield* sessions
 *   .streamEvents({ session: "demo", accept: "text/event-stream", live: "1", after: cursor })
 *   .pipe(Stream.runForEach((frame) => Effect.log(frame.event)));
 * ```
 *
 * ### Acting as the Caller
 * **Example:** Read with the token of each request
 * ```typescript
 * import { AuthorizationError } from "@alchemy.run/nanocode";
 *
 * // Your request handler provides the caller's bearer token.
 * const CallerToken = Context.Reference<Redacted.Redacted<string> | undefined>("CallerToken", {
 *   defaultValue: () => undefined,
 * });
 *
 * const sessions = yield* Nanocode.ReadSessions(Cloudflare.Worker.ref("Assistant"), {
 *   credential: Effect.flatMap(Effect.service(CallerToken), (token) =>
 *     token ? Effect.succeed(token) : Effect.fail(new AuthorizationError({ message: "Sign in" })),
 *   ),
 * });
 * const page = yield* sessions
 *   .listEvents({ session: "demo" })
 *   .pipe(Effect.provideService(CallerToken, Redacted.make(bearer)));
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
  (runner: Worker, token: SessionsCredential) => Effect.Effect<ReadSessionsClient, ConfigError>
> {}

export const ReadSessions = Binding.Service<ReadSessions>("Nanocode.ReadSessions");

/**
 * Bind the runner as a service of the host Worker.
 *
 * @layer
 * @provides Nanocode.ReadSessions
 * @peer @alchemy.run/cloudflare
 */
export const ReadSessionsBinding = Layer.effect(
  ReadSessions,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* Worker;
    return Effect.fn(function* (runner: Worker, token: SessionsCredential) {
      if (!globalThis.__ALCHEMY_RUNTIME__) yield* bindRunner(host, runner);
      const { call, stream } = yield* serviceBinding(env, runner, token);
      return bind(readOperations, call, stream, reads);
    });
  }),
);

/**
 * Call the runner's public URL from any host.
 *
 * @layer
 * @provides Nanocode.ReadSessions
 * @peer @alchemy.run/cloudflare
 */
export const ReadSessionsHttp = Layer.succeed(
  ReadSessions,
  Effect.fn(function* (runner: Worker, token: SessionsCredential) {
    const { call, stream } = yield* publicUrl(runner, token);
    return bind(readOperations, call, stream, reads);
  }),
);
