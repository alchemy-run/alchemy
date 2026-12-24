import * as Docker from "@alchemy.run/docker";
import { openPostgresPool } from "@alchemy.run/sql/PostgresDriver";
import { expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { inMemoryState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";

const { test } = Test.make({ providers: Docker.providers(), state: inMemoryState() });

it.live(
  "a rejected pg close preserves the execution result and caller listeners",
  () =>
    Effect.gen(function* () {
      const caller = () => undefined;
      const pool = yield* Effect.scoped(
        Effect.gen(function* () {
          const pool = yield* openPostgresPool(
            Effect.succeed(Redacted.make("postgres://localhost")),
          );
          pool.on("error", caller);
          // A second end() rejects, as when a consumer already closed the pool.
          yield* Effect.promise(() => pool.end());
          return pool;
        }),
      );
      expect(pool.listeners("error")).toEqual([caller]);
      expect(pool.listenerCount("connect")).toBe(0);
      expect(pool.listenerCount("remove")).toBe(0);
    }),
  { tags: ["unit", "local"] },
);

test.provider(
  "a per-execution pg pool survives idle errors and bounds shutdown with a checked-out client",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const db = yield* stack.deploy(
        Docker.Container("postgres", {
          image: "postgres:17-alpine",
          environment: { POSTGRES_PASSWORD: "alchemy" },
          ports: [{ external: 0, internal: 5432 }],
          start: true,
        }),
      );
      const url = Redacted.make(
        `postgres://postgres:alchemy@127.0.0.1:${db.ports["5432/tcp"]}/postgres`,
      );
      const scope = yield* Scope.make();
      const pool = yield* openPostgresPool(Effect.succeed(url)).pipe(Scope.provide(scope));
      const idle = yield* Effect.tryPromise(() => pool.connect()).pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }),
      );
      idle.release();
      // Exercise pg's own idle listener, which evicts the client and re-emits
      // the disconnect on the pool. The next checkout must still work.
      idle.emit("error", new Error("idle disconnect"));
      expect(pool.idleCount).toBe(0);
      const held = yield* Effect.promise(() => pool.connect());
      const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* Fiber.join(closing).pipe(
        Effect.timeout("3 seconds"),
        Effect.tap(() =>
          Effect.sync(() => {
            expect(pool.ending).toBe(true);
            expect(pool.ended).toBe(false);
            expect(pool.listenerCount("error")).toBe(1);
          }),
        ),
        Effect.ensuring(Effect.sync(() => held.release())),
      );
      yield* Effect.sync(() => pool.listenerCount("error")).pipe(
        Effect.repeat({ until: (n) => n === 0, schedule: Schedule.spaced("50 millis"), times: 10 }),
      );
      expect(pool.ended).toBe(true);
      expect(pool.listenerCount("error")).toBe(0);
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
  { tags: ["provider:docker", "provider:docker:container", "local"], timeout: 90_000 },
);
