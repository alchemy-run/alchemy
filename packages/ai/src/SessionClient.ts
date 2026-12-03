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
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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

/** Where to connect, and from which item. */
export interface ConnectOptions {
  /**
   * Read only the items after this `seq`.
   *
   * @default 0
   */
  readonly after?: number;
}

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(SessionFrame));

/** The route's URL as a WebSocket's, with the cursor. A path is resolved against the page. */
const target = (url: string, after: number | undefined) => {
  const base = (globalThis as { readonly location?: { readonly href?: string } }).location?.href;
  const resolved = new URL(url, base);
  if (resolved.protocol === "http:") resolved.protocol = "ws:";
  if (resolved.protocol === "https:") resolved.protocol = "wss:";
  if (after !== undefined && after > 0) resolved.searchParams.set("after", String(after));
  return resolved.toString();
};

/**
 * Open a socket to the session a route serves. It stays open for as long as
 * the scope does.
 *
 * **Example:** A chat page's connection
 * ```typescript
 * const chat = yield* SessionClient.connect(`/sessions/${id}`, { after: lastSeq });
 *
 * yield* chat.send("Rename the config flag.", { requestId: crypto.randomUUID() });
 * yield* chat.events.pipe(Stream.runForEach(render));
 * ```
 */
export const connect = (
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
        const socket = new WebSocket(target(url, options?.after));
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

/**
 * A served session's events, for as long as they are read. When the socket
 * closes it connects again, from the last item it delivered: the status
 * comes first again, and no item twice.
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
 */
export const events = (url: string, options?: ConnectOptions): Stream.Stream<SessionEvent> =>
  Stream.suspend(() => {
    let after = options?.after ?? 0;
    const read = (): Stream.Stream<SessionEvent> =>
      Stream.unwrap(Effect.map(connect(url, { after }), (connection) => connection.events)).pipe(
        Stream.tap((event) =>
          Effect.sync(() => {
            if (event.type === "item") after = event.seq;
          }),
        ),
        Stream.catchTag("SessionSocketClosed", () =>
          Effect.sleep("1 second").pipe(
            Stream.fromEffectDrain,
            Stream.concat(Stream.suspend(read)),
          ),
        ),
      );
    return read();
  });
