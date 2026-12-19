/**
 * A front end's side of a session served with `session.serve(request)`: the
 * session's events over a WebSocket, and the requests `serve` allowed. The
 * module imports only `effect` and uses the platform's `WebSocket`, so a
 * browser can bundle it.
 *
 * @module
 */
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { SessionFrame, type SessionEvent, type SessionRequest } from "./Session.ts";

/** The socket to the session closed, or never opened. */
export class SessionSocketClosed extends Data.TaggedError("SessionSocketClosed")<{
  readonly code: number;
  readonly reason: string;
}> {}

/** The session did not carry out a request: it was not allowed, or it failed. */
export class SessionRequestFailed extends Data.TaggedError("SessionRequestFailed")<{
  readonly message: string;
}> {}

/** One open socket to a session. */
export interface Connection {
  /**
   * What the session reports, from its status on: every item after `after`,
   * each change of status, and `live`, what the running turn has not stored
   * yet. It fails with `SessionSocketClosed` when the socket closes.
   */
  readonly events: Stream.Stream<SessionEvent, SessionSocketClosed>;
  /** Give the session a message, and return once it is stored. */
  readonly send: (
    text: string,
    options?: { readonly requestId?: string },
  ) => Effect.Effect<void, SessionRequestFailed | SessionSocketClosed>;
  /** Give a working session a message to read at its next step. */
  readonly steer: (
    text: string,
    options?: { readonly requestId?: string },
  ) => Effect.Effect<void, SessionRequestFailed | SessionSocketClosed>;
  /** Take back a queued message, by its `QueuedMessage` id. */
  readonly withdraw: (
    id: string,
  ) => Effect.Effect<void, SessionRequestFailed | SessionSocketClosed>;
  /** Stop the turn that is running. */
  readonly interrupt: Effect.Effect<void, SessionRequestFailed | SessionSocketClosed>;
}

/** Where to connect, from which item, and what to do when the socket closes. */
export interface ConnectOptions {
  /**
   * Read only the items after this `seq`.
   *
   * @default 0
   */
  readonly after?: number;
  /**
   * Read only the last `tail` items stored so far, then what follows: where
   * a long session's page starts. `after` wins when both are set.
   *
   * @default every item
   */
  readonly tail?: number;
  /**
   * Connect again when the socket closes, from the last item read. `true`
   * waits twice as long after each close that follows another, from 1 second
   * to 30, less up to half at random. A function decides: it is given how
   * the socket closed and how many times in a row it has (from 1) with
   * nothing read in between, and gives how long to wait, or `undefined` to
   * stop, and the connection then fails with how it closed. A browser
   * reports a refused upgrade (an expired login, a missing route) as the
   * same close as a lost network, so stop after as many attempts as your
   * page can explain.
   *
   * @default `connect` does not connect again; `events` does, as `true`
   */
  readonly reconnect?:
    | boolean
    | ((closed: SessionSocketClosed, attempt: number) => Duration.Input | undefined);
}

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(SessionFrame));

/** The route's URL as a WebSocket's, with the cursor. A path is resolved against the page. */
const target = (url: string, after: number | undefined, tail: number | undefined) => {
  const base = (globalThis as { readonly location?: { readonly href?: string } }).location?.href;
  const resolved = new URL(url, base);
  if (resolved.protocol === "http:") resolved.protocol = "ws:";
  if (resolved.protocol === "https:") resolved.protocol = "wss:";
  if (after !== undefined && after > 0) resolved.searchParams.set("after", String(after));
  else if (tail !== undefined && tail > 0) resolved.searchParams.set("tail", String(tail));
  return resolved.toString();
};

/** One socket to the session a route serves, open for as long as the scope is. */
const once = (
  url: string,
  options?: ConnectOptions,
): Effect.Effect<Connection, SessionSocketClosed, Scope.Scope> =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<SessionEvent, SessionSocketClosed>();
    const opened = yield* Deferred.make<void, SessionSocketClosed>();
    const pending = new Map<
      string,
      Deferred.Deferred<void, SessionRequestFailed | SessionSocketClosed>
    >();
    let next = 0;

    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const socket = new WebSocket(target(url, options?.after, options?.tail));
        socket.onopen = () => void Deferred.doneUnsafe(opened, Effect.void);
        socket.onmessage = (message) => {
          const decoded = typeof message.data === "string" ? decodeFrame(message.data) : undefined;
          if (decoded === undefined || Option.isNone(decoded)) return;
          const frame = decoded.value;
          if (frame.type !== "reply") return void Queue.offerUnsafe(queue, frame);
          const waiting = pending.get(frame.id);
          if (waiting === undefined) return;
          pending.delete(frame.id);
          Deferred.doneUnsafe(
            waiting,
            frame.error === undefined
              ? Effect.void
              : Effect.fail(new SessionRequestFailed({ message: frame.error })),
          );
        };
        socket.onclose = (event) => {
          const closed = new SessionSocketClosed({ code: event.code, reason: event.reason });
          Deferred.doneUnsafe(opened, Effect.fail(closed));
          Queue.failCauseUnsafe(queue, Cause.fail(closed));
          for (const waiting of pending.values()) Deferred.doneUnsafe(waiting, Effect.fail(closed));
          pending.clear();
        };
        return socket;
      }),
      (socket) => Effect.sync(() => socket.close(1000)),
    );
    yield* Deferred.await(opened);

    type Asked = SessionRequest extends infer R
      ? R extends unknown
        ? Omit<R, "id">
        : never
      : never;
    const ask = (request: Asked) =>
      Effect.gen(function* () {
        const id = String(++next);
        const answered = yield* Deferred.make<void, SessionRequestFailed | SessionSocketClosed>();
        pending.set(id, answered);
        if (socket.readyState !== 1) {
          pending.delete(id);
          return yield* new SessionSocketClosed({ code: 1006, reason: "The socket is closed" });
        }
        yield* Effect.sync(() => socket.send(JSON.stringify({ ...request, id })));
        return yield* Deferred.await(answered);
      });
    const withId = (requestId: string | undefined) =>
      requestId === undefined ? {} : { requestId };

    return {
      events: Stream.fromQueue(queue),
      send: (text, sent) => ask({ type: "send", text, ...withId(sent?.requestId) }),
      steer: (text, sent) => ask({ type: "steer", text, ...withId(sent?.requestId) }),
      withdraw: (queued) => ask({ type: "withdraw", queued }),
      interrupt: ask({ type: "interrupt" }),
    } satisfies Connection;
  });

const backoff = (attempt: number) =>
  Effect.map(Random.next, (jitter) =>
    Duration.millis(Math.min(30_000, 1000 * 2 ** (attempt - 1)) * (1 - jitter / 2)),
  );

/** A connection that outlives its sockets: each that closes is replaced by the next. */
const lasting = (
  url: string,
  options: ConnectOptions | undefined,
): Effect.Effect<Connection, never, Scope.Scope> =>
  Effect.gen(function* () {
    const decide = typeof options?.reconnect === "function" ? options.reconnect : undefined;
    const queue = yield* Queue.unbounded<SessionEvent, SessionSocketClosed>();
    let after = options?.after ?? 0;
    let attempt = 0;
    // The socket that is open, or the one being opened: what a request waits for.
    let current = yield* Deferred.make<Connection, SessionSocketClosed>();
    let opened = false;
    const socket = Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* once(url, {
          after,
          // Only the first socket starts from the end: the next ones from the last item read.
          ...(after > 0 || options?.tail === undefined ? {} : { tail: options.tail }),
        });
        opened = true;
        yield* Deferred.succeed(current, connection);
        yield* connection.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              attempt = 0;
              if (event.type === "item") after = event.seq;
              Queue.offerUnsafe(queue, event);
            }),
          ),
        );
      }),
    );
    yield* socket.pipe(
      Effect.catchTag("SessionSocketClosed", (closed) =>
        Effect.gen(function* () {
          attempt++;
          const wait = decide === undefined ? yield* backoff(attempt) : decide(closed, attempt);
          if (wait === undefined) {
            Queue.failCauseUnsafe(queue, Cause.fail(closed));
            if (opened) current = yield* Deferred.make<Connection, SessionSocketClosed>();
            yield* Deferred.fail(current, closed);
            return yield* closed;
          }
          if (opened) current = yield* Deferred.make<Connection, SessionSocketClosed>();
          opened = false;
          yield* Effect.sleep(wait);
        }),
      ),
      Effect.forever,
      Effect.ignore,
      Effect.forkScoped,
    );
    /** Ask over the socket that is open, or the next one to open. */
    const ask = <A>(
      asked: (
        connection: Connection,
      ) => Effect.Effect<A, SessionRequestFailed | SessionSocketClosed>,
    ) =>
      Effect.flatMap(
        Effect.suspend(() => Deferred.await(current)),
        asked,
      );
    return {
      events: Stream.fromQueue(queue),
      send: (text, sent) => ask((connection) => connection.send(text, sent)),
      steer: (text, sent) => ask((connection) => connection.steer(text, sent)),
      withdraw: (queued) => ask((connection) => connection.withdraw(queued)),
      interrupt: ask((connection) => connection.interrupt),
    } satisfies Connection;
  });

/**
 * Open a socket to the session a route serves. It stays open for as long as
 * the scope does.
 *
 * With `reconnect`, the connection outlives its socket: when one closes the
 * next is opened from the last item read, so `events` carries on with the
 * status, what was stored meanwhile and what is in flight, and no item
 * twice. A request waits for a socket to be open. One that was on its way
 * when the socket closed fails with `SessionSocketClosed` and may or may not
 * have reached the session: send it again under the same `requestId`.
 *
 * **Example:** A chat page's connection
 * ```typescript
 * const chat = yield* SessionClient.connect(`/sessions/${id}`, { after: lastSeq });
 *
 * yield* chat.send("Rename the config flag.", { requestId: crypto.randomUUID() });
 * yield* chat.events.pipe(Stream.runForEach(render));
 * ```
 *
 * **Example:** A chat page that survives a lost network
 * ```typescript
 * const chat = yield* SessionClient.connect(`/sessions/${id}`, { tail: 30, reconnect: true });
 * ```
 */
export const connect = (
  url: string,
  options?: ConnectOptions,
): Effect.Effect<Connection, SessionSocketClosed, Scope.Scope> =>
  options?.reconnect === undefined || options.reconnect === false
    ? once(url, options)
    : lasting(url, options);

/**
 * A served session's events, for as long as they are read: `connect` with
 * `reconnect`, when all a page does is read. When the socket closes it
 * connects again, from the last item it delivered: the status comes first
 * again, then what was stored meanwhile and what is in flight, and no item
 * twice. It waits longer after each close that follows another.
 *
 * **Example:** Follow a session from a page
 * ```typescript
 * yield* SessionClient.events(`/sessions/${id}`).pipe(
 *   Stream.runForEach((event) =>
 *     Effect.sync(() => {
 *       if (event.type === "live") showDraft(event.text, event.tools);
 *       if (event.type === "item") append(event.seq, event.item);
 *       if (event.type === "status") setWorking(event.status === "working");
 *     }),
 *   ),
 * );
 * ```
 *
 * **Example:** Give up after five closes in a row
 * ```typescript
 * SessionClient.events(`/sessions/${id}`, {
 *   reconnect: (_closed, attempt) => (attempt > 5 ? undefined : "2 seconds"),
 * });
 * ```
 */
export const events = (
  url: string,
  options?: ConnectOptions,
): Stream.Stream<SessionEvent, SessionSocketClosed> =>
  Stream.unwrap(
    Effect.map(
      connect(url, { ...options, reconnect: options?.reconnect ?? true }),
      (connection) => connection.events,
    ),
  );
