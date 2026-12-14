import {
  LIVE_BACKLOG_FRAMES,
  type LiveFrame,
  liveSocket,
} from "@alchemy.run/effect-cluster/internal/LiveSocket";
import { describe, expect, it } from "@alchemy.run/test";
import type { ObjectSocket } from "alchemy/Workers/ObjectHost";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

describe("Cluster live reads", { tags: ["unit", "local", "provider:cluster"] }, () => {
  it.live("a live read that falls behind is closed, and holds no more frames", () =>
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<LiveFrame, Cause.Done>();
      const open = new Map<ObjectSocket, Queue.Queue<LiveFrame, Cause.Done>>();
      const socket = liveSocket(queue, open);
      // Its caller takes nothing while the object keeps pushing.
      for (let n = 0; n < LIVE_BACKLOG_FRAMES * 2; n++) yield* socket.send(`frame ${n}`);
      const frames = yield* Queue.takeAll(queue);
      expect(frames).toHaveLength(LIVE_BACKLOG_FRAMES + 1);
      expect(frames.at(-2)).toEqual({ _tag: "Frame", text: `frame ${LIVE_BACKLOG_FRAMES - 1}` });
      // Try again later: the client resumes from the cursor of the last frame it has.
      expect(frames.at(-1)).toEqual({
        _tag: "Close",
        code: 1013,
        reason: "This live read fell behind",
      });
      expect(open.size).toBe(0);
    }),
  );

  it.live("a live read that keeps up is never closed", () =>
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<LiveFrame, Cause.Done>();
      const socket = liveSocket(queue, new Map());
      for (let n = 0; n < LIVE_BACKLOG_FRAMES * 2; n++) {
        yield* socket.send(`frame ${n}`);
        yield* Queue.take(queue);
      }
      yield* socket.close(1000, "");
      expect(yield* Queue.takeAll(queue)).toEqual([{ _tag: "Close", code: 1000, reason: "" }]);
    }),
  );
});
