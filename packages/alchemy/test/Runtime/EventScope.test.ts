import { describe, expect, it } from "@alchemy.run/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import { withEventScope } from "../../src/Runtime/EventScope.ts";

describe("withEventScope", { tags: ["unit"] }, () => {
  it.effect("runs finalizers before it returns, not on the surrounding scope", () =>
    Effect.gen(function* () {
      const log: string[] = [];
      const outer = yield* Scope.make();
      yield* Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => void log.push("finalizer")));
        log.push("handler");
      }).pipe(withEventScope, Effect.provideService(Scope.Scope, outer));
      log.push("ack");
      expect(log).toEqual(["handler", "finalizer", "ack"]);
    }),
  );

  it.effect("a failing finalizer doesn't change a handler's success", () =>
    Effect.gen(function* () {
      const result = yield* Effect.addFinalizer(() => Effect.die("cleanup")).pipe(
        Effect.as("handled"),
        withEventScope,
      );
      expect(result).toBe("handled");
    }),
  );

  it.effect("a failing finalizer doesn't replace a handler's failure", () =>
    Effect.gen(function* () {
      const error = yield* Effect.addFinalizer(() => Effect.die("cleanup")).pipe(
        Effect.andThen(Effect.fail("handler")),
        withEventScope,
        Effect.flip,
      );
      expect(error).toBe("handler");
    }),
  );

  it.effect("runs finalizers when the handler is interrupted", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const closed: Array<Exit.Exit<unknown, unknown>> = [];
      const fiber = yield* Effect.addFinalizer((exit) =>
        Effect.sync(() => void closed.push(exit)),
      ).pipe(
        Effect.andThen(Deferred.succeed(started, undefined)),
        Effect.andThen(Effect.never),
        withEventScope,
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      expect(closed.length).toBe(1);
      expect(Exit.hasInterrupts(closed[0]!)).toBe(true);
    }),
  );
});
