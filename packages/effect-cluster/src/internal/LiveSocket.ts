/**
 * A live read as the instance's object sees it: a socket whose frames its
 * caller takes from a queue.
 *
 * @internal
 */
import type { ObjectSocket } from "alchemy/Workers/ObjectHost";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

/** What a live read's socket sends, crossing from the object to the caller that holds the socket. */
export const LiveFrame = Schema.Union([
  Schema.TaggedStruct("Frame", { text: Schema.String }),
  Schema.TaggedStruct("Close", { code: Schema.Number, reason: Schema.String }),
]);
export type LiveFrame = typeof LiveFrame.Type;

/**
 * Frames a live read may hold that its caller has not taken yet. A read that
 * falls further behind is closed (1013, try again later): its client resumes
 * from the cursor of the last frame it has, and doesn't hold the runner's
 * memory while it can't keep up.
 */
export const LIVE_BACKLOG_FRAMES = 1_000;

export const liveSocket = (
  queue: Queue.Queue<LiveFrame, Cause.Done>,
  open: Map<ObjectSocket, Queue.Queue<LiveFrame, Cause.Done>>,
): ObjectSocket => {
  let attachment: unknown = null;
  const close = (code: number, reason: string) =>
    Effect.gen(function* () {
      if (!open.delete(socket)) return;
      yield* Queue.offer(queue, { _tag: "Close", code, reason });
      yield* Queue.end(queue);
    });
  const socket: ObjectSocket = {
    send: (text) =>
      Effect.gen(function* () {
        if (!open.has(socket)) return;
        if ((yield* Queue.size(queue)) >= LIVE_BACKLOG_FRAMES) {
          return yield* close(1013, "This live read fell behind");
        }
        yield* Queue.offer(queue, { _tag: "Frame", text });
      }),
    close,
    serializeAttachment: (value) => {
      attachment = value === undefined ? null : structuredClone(value);
    },
    deserializeAttachment: <T>() =>
      (attachment === null ? null : structuredClone(attachment)) as T | null,
  };
  open.set(socket, queue);
  return socket;
};
