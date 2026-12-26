import type * as AI from "@alchemy.run/ai";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";

/**
 * Prompt `session`, stop the turn once it has called a tool, and give what
 * the prompt failed with. Then prompt it again: a stopped turn is not the
 * end of its session.
 */
export const stopping = Effect.fn(function* (session: AI.Session, text: string, next: string) {
  const waiting = yield* Effect.forkChild(Effect.result(session.prompt(text)));
  yield* session.history({ take: 200 }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: ({ items }) =>
        items.some(({ item }) => item.type === "assistant" && item.toolCalls.length > 0),
      times: 90,
    }),
  );
  yield* session.interrupt;
  const stopped = yield* Fiber.join(waiting);
  return {
    stopped:
      stopped._tag === "Success"
        ? { _tag: "answered", ...stopped.success }
        : stopped.failure._tag === "TurnFailed"
          ? {
              _tag: stopped.failure._tag,
              process: stopped.failure.process,
              key: stopped.failure.key,
              stopReason: stopped.failure.stopReason,
              message: stopped.failure.message,
            }
          : { _tag: stopped.failure._tag, message: stopped.failure.message },
    next: yield* session.prompt(next),
  };
});
