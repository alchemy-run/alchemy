import type { Database } from "bun:sqlite";
import { describe, expect, it } from "@alchemy.run/test";
import { CallbackError } from "alchemy/Callback";
import { RuntimeContext } from "alchemy/RuntimeContext";
import type { AlarmCallback, AlarmRetryPolicy } from "alchemy/Workers/Workerd/AlarmCallback";
import * as Move from "alchemy/Workers/Workerd/DurableObjectMove";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { makeAlarmScheduler } from "./fixtures/alarm-scheduler.ts";

describe(
  "durable callback scheduling policy",
  {
    tags: ["unit", "local", "provider:cloudflare", "provider:cloudflare:worker"],
  },
  () => {
    it.effect("acknowledges a successful job after persisting its recovery wake", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const delivered: string[] = [];
        const callback = yield* fixture.register("archive", (payload: string) =>
          Effect.gen(function* () {
            expect(fixture.alarm!).toBeGreaterThan(yield* Clock.currentTimeMillis);
            delivered.push(payload);
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: "saved" });
        yield* fixture.fire;
        expect(delivered).toEqual(["saved"]);
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("backs off failures durably across instance reconstruction", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const register = () =>
          fixture.register("broken", () => Effect.fail("unavailable"), {
            delay: "1 second",
            maxAttempts: 8,
          });
        const callback = yield* register();
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        yield* fixture.fire;
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(1_000);
        fixture.restart();
        yield* register();
        fixture.seal();
        yield* fixture.fire;
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(2_000);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    for (const changeId of [false, true]) {
      it.effect(
        `bounds successful self-rearms${changeId ? " across cancellation and changed IDs" : ""}`,
        () =>
          Effect.gen(function* () {
            const fixture = yield* makeAlarmScheduler;
            let deliveries = 0;
            const callback: AlarmCallback<null> = yield* fixture.register(
              "loop",
              () =>
                Effect.gen(function* () {
                  yield* callback.cancel(String(changeId ? deliveries : 0));
                  deliveries++;
                  yield* callback.schedule(String(changeId ? deliveries : 0), {
                    after: 0,
                    payload: null,
                  });
                }),
              { delay: "1 second", maxAttempts: 8 },
            );
            fixture.seal();
            yield* callback.schedule("0", { after: 0, payload: null });
            for (const delay of [
              1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 3_600_000, 3_600_000,
            ]) {
              yield* fixture.fire;
              expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(delay);
            }
            expect(deliveries).toBe(9);
          }).pipe(Effect.provide(RuntimeContext.phantom)),
      );
    }

    it.effect(
      "spaces retries from failure completion when a handler outlasts its recovery delay",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const callback = yield* fixture.register(
            "slow",
            () =>
              Effect.gen(function* () {
                yield* TestClock.adjust("10 seconds");
                return yield* Effect.fail("still unavailable");
              }),
            { delay: "1 second", maxAttempts: 8 },
          );
          fixture.seal();
          yield* callback.schedule("a", { after: 0, payload: null });
          yield* fixture.fire;
          expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(1_000);
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("parks repeated failures and preserves parking after reconstruction", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const register = () =>
          fixture.register("broken", () => Effect.fail("unavailable"), {
            delay: "1 second",
            maxAttempts: 8,
          });
        const callback = yield* register();
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        for (let attempt = 0; attempt < 8; attempt++) yield* fixture.fire;
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(3_600_000);
        fixture.restart();
        yield* register();
        fixture.seal();
        yield* fixture.fire;
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(3_600_000);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("enforces a one-second floor for subsecond retry delays", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("broken", () => Effect.fail("unavailable"), {
          delay: "1 millis",
        });
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        yield* fixture.fire;
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(1_000);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("rejects a detached self-rearm after the callback invocation ends", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const release = yield* Deferred.make<void>();
        let detached: Fiber.Fiber<void, unknown> | undefined;
        const callback: AlarmCallback<null> = yield* fixture.register("detached", () =>
          Effect.gen(function* () {
            detached = yield* Deferred.await(release).pipe(
              Effect.andThen(() => callback.schedule("a", { after: 0, payload: null })),
              Effect.forkDetach,
            );
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        yield* fixture.fire;
        yield* Deferred.succeed(release, undefined);
        expect(Exit.isFailure(yield* Fiber.await(detached!))).toBe(true);
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("continues unrelated due work when a callback fails", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        let delivered = false;
        const broken = yield* fixture.register("a", () => Effect.fail("unavailable"));
        const healthy = yield* fixture.register("b", () =>
          Effect.sync(() => {
            delivered = true;
          }),
        );
        fixture.seal();
        yield* broken.schedule("a", { after: 0, payload: null });
        yield* healthy.schedule("b", { after: 0, payload: null });
        yield* fixture.fire;
        expect(delivered).toBe(true);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect(
      "preserves the requested deadline and inspects status without decoding payloads",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const callback = yield* fixture.register("broken", () => Effect.fail("unavailable"), {
            delay: "1 second",
          });
          fixture.seal();
          yield* callback.schedule("a", {
            at: 15_000,
            payload: null,
            progress: 0,
          });
          expect(yield* callback.getStatus("a")).toEqual({
            scheduledAt: 15_000,
            retryAt: undefined,
            attempts: 0,
            parked: false,
            progress: 0,
          });
          yield* fixture.fire;
          const status = yield* callback.getStatus("a");
          expect(status).toEqual({
            scheduledAt: 15_000,
            retryAt: 16_000,
            attempts: 1,
            parked: false,
            progress: 0,
          });
          fixture.db.run("UPDATE alchemy_alarm_callbacks SET payload = 'invalid json'");
          expect(yield* callback.getStatus("a")).toEqual(status);
          yield* callback.cancel("a");
          expect(yield* callback.getStatus("a")).toBeUndefined();
          expect(fixture.alarm).toBeNull();
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect(
      "keeps parked jobs parked when the budget grows and resumes only on new progress or external enrollment",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const register = (maxAttempts: number) =>
            fixture.register("broken", () => Effect.fail("unavailable"), {
              delay: "2 seconds",
              maxAttempts,
              parkedDelay: "2 hours",
            });
          let callback = yield* register(2);
          fixture.seal();
          yield* callback.schedule("a", {
            after: 0,
            payload: null,
            progress: 1,
          });
          yield* fixture.fire;
          yield* fixture.fire;
          const parked = yield* callback.getStatus("a");
          expect(parked?.parked).toBe(true);
          expect(parked?.attempts).toBe(2);
          expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(7_200_000);
          fixture.restart();
          callback = yield* register(20);
          fixture.seal();
          yield* fixture.fire;
          expect((yield* callback.getStatus("a"))?.attempts).toBe(2);
          expect((yield* callback.getStatus("a"))?.parked).toBe(true);
          const nextWake = fixture.alarm;
          for (const progress of [0, 1]) {
            yield* callback.schedule("a", {
              after: 0,
              payload: "stale",
              progress,
            });
            expect(fixture.alarm).toBe(nextWake);
          }
          yield* callback.schedule("a", {
            after: 0,
            payload: "new",
            progress: 2,
          });
          expect(yield* callback.getStatus("a")).toEqual({
            scheduledAt: yield* Clock.currentTimeMillis,
            retryAt: undefined,
            attempts: 0,
            parked: false,
            progress: 2,
          });
          yield* fixture.fire;
          yield* callback.schedule("a", {
            after: 0,
            payload: "explicit recovery",
          });
          expect((yield* callback.getStatus("a"))?.attempts).toBe(0);
          expect((yield* callback.getStatus("a"))?.progress).toBe(2);
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("weighs another callback's cursor without letting it hide a schedule", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const delivered: string[] = [];
        const target = yield* fixture.register(
          "target",
          (id: string) => Effect.sync(() => delivered.push(id)),
          { delay: "1 second", maxAttempts: 8 },
        );
        const source = yield* fixture.register(
          "source",
          () =>
            Effect.gen(function* () {
              yield* target.schedule("behind", { after: 0, payload: "behind", progress: 1 });
              yield* target.schedule("past", { after: 0, payload: "past", progress: 101 });
            }),
          { delay: "1 second", maxAttempts: 8 },
        );
        fixture.seal();
        yield* source.schedule("s", { after: 0, payload: null, progress: 100 });
        yield* fixture.fire;
        // Behind the source's cursor: scheduled under its own cursor, with the
        // source's budget. Past it: progress, so a fresh budget.
        expect(yield* target.getStatus("behind")).toMatchObject({ attempts: 1, progress: 1 });
        expect(yield* target.getStatus("past")).toMatchObject({ attempts: 0, progress: 101 });
        yield* fixture.fire;
        expect(delivered).toEqual(["past"]);
        yield* fixture.fire;
        expect(delivered).toEqual(["past", "behind"]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    for (const changeId of [false, true]) {
      it.effect(
        `resets the budget for committed forward progress${changeId ? " across IDs" : ""}`,
        () =>
          Effect.gen(function* () {
            const fixture = yield* makeAlarmScheduler;
            fixture.db.exec(
              "CREATE TABLE source (version INTEGER NOT NULL); INSERT INTO source VALUES (0)",
            );
            let version = 0;
            const callback: AlarmCallback<null> = yield* fixture.register(
              "progress",
              () =>
                fixture.state.storage.transaction(
                  Effect.gen(function* () {
                    version++;
                    yield* fixture.state.storage.sql.exec("UPDATE source SET version = ?", version);
                    yield* callback.schedule(String(changeId ? version : 0), {
                      after: 0,
                      payload: null,
                      progress: version,
                    });
                  }),
                ),
              { delay: "1 second", maxAttempts: 2 },
            );
            fixture.seal();
            yield* callback.schedule("0", {
              after: 0,
              payload: null,
              progress: 0,
            });
            for (let i = 1; i <= 8; i++) {
              yield* fixture.fire;
              const status = yield* callback.getStatus(String(changeId ? i : 0));
              expect(status?.attempts).toBe(0);
              expect(status?.parked).toBe(false);
              expect(status?.progress).toBe(i);
              expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(1);
            }
            expect(fixture.db.query("SELECT version FROM source").get()).toEqual({ version: 8 });
          }).pipe(Effect.provide(RuntimeContext.phantom)),
      );
    }

    it.effect(
      "rolls back application progress and self-rearms together without undoing the persisted recovery attempt",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          fixture.db.exec(
            "CREATE TABLE source (version INTEGER NOT NULL); INSERT INTO source VALUES (0)",
          );
          const callback: AlarmCallback<null> = yield* fixture.register(
            "rollback",
            () =>
              fixture.state.storage.transaction(
                Effect.gen(function* () {
                  yield* fixture.state.storage.sql.exec("UPDATE source SET version = 1");
                  yield* callback.schedule("a", {
                    after: 0,
                    payload: null,
                    progress: 1,
                  });
                  return yield* Effect.fail("rollback progress");
                }),
              ),
            { delay: "1 second", maxAttempts: 1 },
          );
          fixture.seal();
          yield* callback.schedule("a", {
            at: 15_000,
            payload: null,
            progress: 0,
          });
          yield* fixture.fire;
          expect(fixture.db.query("SELECT version FROM source").get()).toEqual({
            version: 0,
          });
          expect(yield* callback.getStatus("a")).toEqual({
            scheduledAt: 15_000,
            retryAt: 3_615_000,
            attempts: 1,
            parked: true,
            progress: 0,
          });
          expect(fixture.alarm).toBe(3_615_000);
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect(
      "charges multiple self-rearms followed by failure only once and preserves the last replacement",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const callback: AlarmCallback<string> = yield* fixture.register(
            "replace",
            () =>
              Effect.gen(function* () {
                yield* callback.schedule("a", {
                  after: "1 minute",
                  payload: "first",
                });
                yield* callback.schedule("a", {
                  after: "2 minutes",
                  payload: "last",
                });
                return yield* Effect.fail("old attempt failed");
              }),
            { delay: "1 second", maxAttempts: 8 },
          );
          fixture.seal();
          yield* callback.schedule("a", { after: 0, payload: "initial" });
          yield* fixture.fire;
          const now = yield* Clock.currentTimeMillis;
          expect(yield* callback.getStatus("a")).toEqual({
            scheduledAt: now + 120_000,
            retryAt: now + 1_000,
            attempts: 1,
            parked: false,
            progress: undefined,
          });
          expect(fixture.alarm).toBe(now + 120_000);
          expect(fixture.db.query("SELECT payload FROM alchemy_alarm_callbacks").get()).toEqual({
            payload: '"last"',
          });
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("does not overwrite an external replacement when an older delivery fails", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const callback = yield* fixture.register(
          "replace",
          () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return yield* Effect.fail("stale failure");
            }),
          { delay: "1 second", maxAttempts: 8 },
        );
        fixture.seal();
        yield* callback.schedule("a", {
          after: 0,
          payload: null,
          progress: 1,
        });
        const delivery = yield* fixture.fire.pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* callback.schedule("a", {
          after: "5 minutes",
          payload: "replacement",
          progress: 2,
        });
        const replacement = yield* callback.getStatus("a");
        const wake = fixture.alarm;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(delivery);
        expect(yield* callback.getStatus("a")).toEqual(replacement);
        expect(fixture.alarm).toBe(wake);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("parks missing handlers and delivers retained work when the handler returns", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("removed", () => Effect.void);
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        fixture.restart();
        fixture.seal();
        // An unregistered callback uses the default policy: parked after 12.
        for (let i = 0; i < 12; i++) yield* fixture.fire;
        expect((yield* callback.getStatus("a"))?.parked).toBe(true);
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(3_600_000);
        fixture.restart();
        let delivered = false;
        yield* fixture.register("removed", () =>
          Effect.sync(() => {
            delivered = true;
          }),
        );
        fixture.seal();
        yield* fixture.fire;
        expect(delivered).toBe(true);
        expect(yield* callback.getStatus("a")).toBeUndefined();
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect(
      "migrates version-one callback rows atomically while preserving their native wake",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          fixture.db.exec(`
        CREATE TABLE alchemy_alarm_schema (id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
        INSERT INTO alchemy_alarm_schema VALUES (1, 1);
        CREATE TABLE alchemy_scheduled_events (id TEXT PRIMARY KEY, run_at INTEGER NOT NULL, repeat_ms INTEGER, payload TEXT NOT NULL);
        CREATE TABLE alchemy_alarm_callbacks (
          callback TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL,
          run_at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (callback, id)
        );
        CREATE INDEX idx_alchemy_alarm_callbacks_run_at ON alchemy_alarm_callbacks (run_at, callback, id);
        INSERT INTO alchemy_alarm_callbacks VALUES ('legacy', 'a', 'existing-version', 15000, 'null');
      `);
          yield* Effect.promise(() => fixture.raw.storage.setAlarm(15_000));
          const before = fixture.db.query("SELECT * FROM sqlite_master ORDER BY name").all();
          const callback = yield* fixture.register("legacy", () => Effect.void);
          fixture.seal();
          const rollback = yield* fixture.state.storage
            .transaction(
              Effect.gen(function* () {
                yield* callback.getStatus("a");
                return yield* Effect.fail("rollback migration");
              }),
            )
            .pipe(Effect.exit);
          expect(Exit.isFailure(rollback)).toBe(true);
          expect(fixture.db.query("SELECT * FROM sqlite_master ORDER BY name").all()).toEqual(
            before,
          );
          expect(fixture.alarm).toBe(15_000);
          expect(yield* callback.getStatus("a")).toEqual({
            scheduledAt: 15_000,
            retryAt: undefined,
            attempts: 0,
            parked: false,
            progress: undefined,
          });
          expect(fixture.db.query("SELECT version FROM alchemy_alarm_schema").get()).toEqual({
            version: 2,
          });
          expect(
            fixture.db.query("SELECT version, payload FROM alchemy_alarm_callbacks").get(),
          ).toEqual({ version: "existing-version", payload: "null" });
          expect(fixture.alarm).toBe(15_000);
          yield* fixture.fire;
          expect(fixture.alarm).toBeNull();
        }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    for (const retry of [
      { delay: 0 },
      { delay: Infinity },
      { maxAttempts: 0 },
      { maxAttempts: 1.5 },
      { maxAttempts: Infinity },
      { parkedDelay: "59 minutes" },
      { parkedDelay: Infinity },
      { delay: "2 hours", parkedDelay: "1 hour" },
    ] satisfies AlarmRetryPolicy[]) {
      it.effect(`rejects invalid retry policy ${JSON.stringify(retry)}`, () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const exit = yield* fixture
            .register("invalid", () => Effect.void, retry)
            .pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(CallbackError);
          expect(fixture.alarm).toBeNull();
        }).pipe(Effect.provide(RuntimeContext.phantom)),
      );
    }

    it.effect("rejects invalid source cursors without replacing pending work", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("invalid", () => Effect.void);
        fixture.seal();
        yield* callback.schedule("a", { after: "1 minute", payload: null });
        const before = yield* callback.getStatus("a");
        for (const progress of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
          const exit = yield* callback
            .schedule("a", { after: 0, payload: null, progress })
            .pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
          expect(yield* callback.getStatus("a")).toEqual(before);
        }
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );
    it.effect("reports committed parking once even when a later rearm rolls back", () => {
      const reports: unknown[][] = [];
      const logger = Logger.make(({ message }) => {
        if (Array.isArray(message) && message[0] === "Durable Object alarm callback parked") {
          reports.push(message);
        }
      });
      return Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback: AlarmCallback<string> = yield* fixture.register(
          "PRIVATE_CALLBACK",
          () =>
            fixture.state.storage.transaction(
              Effect.gen(function* () {
                yield* callback.schedule("PRIVATE_ID", {
                  after: 0,
                  payload: "PRIVATE_PAYLOAD",
                });
                return yield* Effect.fail("rollback rearm");
              }),
            ),
          { delay: "1 second", maxAttempts: 1 },
        );
        fixture.seal();
        yield* callback.schedule("PRIVATE_ID", {
          after: 0,
          payload: "PRIVATE_PAYLOAD",
        });
        yield* fixture.fire;
        expect(reports).toHaveLength(1);
        expect(reports[0]).toEqual([
          "Durable Object alarm callback parked",
          { attempts: 1, retryAt: fixture.alarm },
        ]);
        yield* fixture.fire;
        expect(reports).toHaveLength(1);
      }).pipe(
        Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
        Effect.provide(RuntimeContext.phantom),
      );
    });
    it.effect("keeps a recurring job pending and collapses runs missed while one ran", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const start = yield* Clock.currentTimeMillis;
        const delivered: number[] = [];
        const callback = yield* fixture.register("tick", (payload: string) =>
          Effect.gen(function* () {
            delivered.push((yield* Clock.currentTimeMillis) - start);
            expect(payload).toBe("sweep");
            // The second run outlasts three more intervals.
            if (delivered.length === 2) yield* TestClock.adjust("35 seconds");
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { every: "10 seconds", payload: "sweep" });
        expect(fixture.alarm! - start).toBe(10_000);
        yield* fixture.fire;
        expect(fixture.alarm! - start).toBe(20_000);
        yield* fixture.fire;
        // 30, 40 and 50 seconds passed while it ran: they collapse into 60.
        expect(fixture.alarm! - start).toBe(60_000);
        yield* fixture.fire;
        expect(delivered).toEqual([10_000, 20_000, 60_000]);
        expect(yield* callback.getStatus("a")).toEqual({
          scheduledAt: start + 70_000,
          retryAt: undefined,
          attempts: 0,
          parked: false,
          progress: undefined,
        });
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("retries a failed recurring run, then continues on its schedule", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const start = yield* Clock.currentTimeMillis;
        let attempts = 0;
        const callback = yield* fixture.register(
          "tick",
          () => (++attempts === 1 ? Effect.fail("unavailable") : Effect.void),
          { delay: "1 second" },
        );
        fixture.seal();
        yield* callback.schedule("a", { every: "10 seconds", payload: null });
        yield* fixture.fire;
        expect(fixture.alarm! - start).toBe(11_000);
        yield* fixture.fire;
        expect(attempts).toBe(2);
        expect(fixture.alarm! - start).toBe(20_000);
        expect((yield* callback.getStatus("a"))?.attempts).toBe(0);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("runs a cron job on each match of its expression", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const delivered: number[] = [];
        const callback = yield* fixture.register("report", () =>
          Effect.gen(function* () {
            delivered.push(yield* Clock.currentTimeMillis);
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { cron: "*/15 * * * * *", payload: null });
        yield* fixture.fire;
        yield* fixture.fire;
        expect(delivered).toEqual([15_000, 30_000]);
        expect(fixture.alarm).toBe(45_000);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("stops a recurring job cancelled or replaced while it ran", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const start = yield* Clock.currentTimeMillis;
        const cancelled: AlarmCallback<null> = yield* fixture.register("cancelled", () =>
          cancelled.cancel("a"),
        );
        let replacements = 0;
        const replaced: AlarmCallback<null> = yield* fixture.register("replaced", () =>
          replacements++ === 0
            ? replaced.schedule("a", { after: "1 minute", payload: null })
            : Effect.void,
        );
        fixture.seal();
        yield* cancelled.schedule("a", { every: "10 seconds", payload: null });
        yield* replaced.schedule("a", { every: "10 seconds", payload: null });
        yield* fixture.fire;
        expect(yield* cancelled.getStatus("a")).toBeUndefined();
        expect((yield* replaced.getStatus("a"))?.scheduledAt).toBe(start + 70_000);
        yield* fixture.fire;
        // The replacement ran once and was acknowledged, like any one-off job.
        expect(yield* replaced.getStatus("a")).toBeUndefined();
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("adds recurrence to a version-two table without changing its version", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("tick", (_: null) => Effect.void);
        fixture.seal();
        // A table as releases without recurrence left it, with a job pending.
        yield* callback.schedule("b", { after: "1 hour", payload: null });
        fixture.db.exec("ALTER TABLE alchemy_alarm_callbacks DROP COLUMN recurrence");
        fixture.restart();
        const restarted = yield* fixture.register("tick", (_: null) => Effect.void);
        fixture.seal();
        yield* restarted.schedule("a", { every: "10 seconds", payload: null });
        expect(fixture.db.query("SELECT version FROM alchemy_alarm_schema").get()).toEqual({
          version: 2,
        });
        expect(
          fixture.db
            .query(
              "SELECT recurrence IS NOT NULL AS recurring FROM alchemy_alarm_callbacks WHERE id = 'a'",
            )
            .get(),
        ).toEqual({ recurring: 1 });
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("runs a recurring job once after a release without recurrence replaced it", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("tick", (_: null) => Effect.void);
        fixture.seal();
        yield* callback.schedule("a", { every: "10 seconds", payload: null });
        // An older release rescheduling the job writes a new version and
        // leaves the column it doesn't know about.
        fixture.db.exec("UPDATE alchemy_alarm_callbacks SET version = 'older-release'");
        yield* fixture.fire;
        expect(yield* callback.getStatus("a")).toBeUndefined();
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    // SQLite gives every table and index a page of its own, 4 KB even when empty.
    const schedulerTables = (fixture: { readonly db: Database }) =>
      fixture.db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE name LIKE '%alchemy_%' ORDER BY name",
        )
        .all()
        .map(({ name }) => name);

    it.effect("stores nothing before a job is scheduled, and nothing once none is left", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("once", () => Effect.void);
        fixture.seal();
        expect(yield* callback.getStatus("a")).toBeUndefined();
        yield* callback.cancel("a");
        expect(schedulerTables(fixture)).toEqual([]);

        yield* callback.schedule("a", { after: 0, payload: null });
        yield* callback.schedule("b", { after: "1 hour", payload: null });
        yield* fixture.fire;
        expect(schedulerTables(fixture)).toContain("alchemy_alarm_callbacks");
        expect((yield* callback.getStatus("b"))?.scheduledAt).toBe(fixture.alarm!);

        yield* callback.cancel("b");
        expect(schedulerTables(fixture)).toEqual([]);
        expect(fixture.alarm).toBeNull();
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("an object that keeps scheduling keeps its tables, until its next instance", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("often", () => Effect.void);
        fixture.seal();
        for (const kept of [false, true, true]) {
          yield* callback.schedule("a", { after: 0, payload: null });
          yield* fixture.fire;
          expect(schedulerTables(fixture).length > 0).toBe(kept);
        }
        fixture.restart();
        fixture.seal();
        expect(schedulerTables(fixture)).toEqual([]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("a handler that cancels its own job, the last one, finishes its pass", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        let ran = 0;
        const callback: AlarmCallback<null> = yield* fixture.register("self", () =>
          Effect.gen(function* () {
            ran += 1;
            yield* callback.cancel("a");
            yield* callback.cancel("b");
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        yield* callback.schedule("b", { after: 0, payload: null });
        yield* fixture.fire;
        // `b` was cancelled before the pass reached it.
        expect(ran).toBe(1);
        expect(fixture.alarm).toBeNull();
        expect(schedulerTables(fixture)).toEqual([]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("a cursor the object has open keeps the tables, and fails nothing", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("work", () => Effect.void);
        fixture.seal();
        fixture.db.exec("CREATE TABLE mine (n INTEGER); INSERT INTO mine VALUES (1), (2)");
        yield* callback.schedule("a", { after: 0, payload: null });
        const reading = fixture.db.prepare("SELECT n FROM mine");
        reading.iterate().next();
        yield* callback.cancel("a");
        expect(yield* callback.getStatus("a")).toBeUndefined();
        expect(schedulerTables(fixture).length).toBeGreaterThan(0);
        reading.finalize();
        fixture.restart();
        fixture.seal();
        expect(schedulerTables(fixture)).toEqual([]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("a job scheduled after the transaction that created the tables rolled back", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const delivered: Array<string> = [];
        const callback = yield* fixture.register("work", (id: string) =>
          Effect.sync(() => void delivered.push(id)),
        );
        fixture.seal();
        const rolledBack = yield* fixture.state.storage
          .transaction(
            Effect.gen(function* () {
              yield* callback.schedule("a", { after: 0, payload: "a" });
              yield* callback.schedule("b", { after: 0, payload: "b" });
              return yield* Effect.fail("rolled back");
            }),
          )
          .pipe(Effect.exit);
        expect(Exit.isFailure(rolledBack)).toBe(true);
        expect(schedulerTables(fixture)).toEqual([]);
        yield* callback.schedule("c", { after: 0, payload: "c" });
        yield* fixture.fire;
        expect(delivered).toEqual(["c"]);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("a job whose cancellation rolled back still runs", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        let ran = 0;
        const callback = yield* fixture.register("work", () =>
          Effect.sync(() => {
            ran += 1;
          }),
        );
        fixture.seal();
        yield* callback.schedule("a", { after: 0, payload: null });
        yield* fixture.state.storage
          .transaction(Effect.andThen(callback.cancel("a"), Effect.fail("rolled back")))
          .pipe(Effect.exit);
        expect(yield* callback.getStatus("a")).toBeDefined();
        yield* fixture.fire;
        expect(ran).toBe(1);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("an instance drops the empty tables an earlier release left, and no others", () =>
      Effect.gen(function* () {
        const left = `
          CREATE TABLE alchemy_scheduled_events (id TEXT PRIMARY KEY, run_at INTEGER NOT NULL, repeat_ms INTEGER, payload TEXT NOT NULL);
          CREATE INDEX idx_alchemy_scheduled_events_run_at ON alchemy_scheduled_events (run_at);
          CREATE TABLE alchemy_alarm_callbacks (callback TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL, run_at INTEGER NOT NULL, payload TEXT NOT NULL, scheduled_at INTEGER NOT NULL DEFAULT 0, retry_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, parked INTEGER NOT NULL DEFAULT 0, progress INTEGER NOT NULL DEFAULT -1, recurrence TEXT, PRIMARY KEY (callback, id));
          CREATE INDEX idx_alchemy_alarm_callbacks_run_at ON alchemy_alarm_callbacks (run_at, callback, id);
          CREATE TABLE alchemy_alarm_schema (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
          INSERT INTO alchemy_alarm_schema VALUES (1, 2)`;
        for (const [rows, kept] of [
          ["", false],
          [
            "INSERT INTO alchemy_alarm_callbacks VALUES ('work', 'a', 'v', 10000, 'null', 10000, NULL, 0, 0, -1, NULL)",
            true,
          ],
          ["INSERT INTO alchemy_scheduled_events VALUES ('a', 90000, NULL, 'null')", true],
          ["UPDATE alchemy_alarm_schema SET version = 3", true],
        ] as const) {
          const fixture = yield* makeAlarmScheduler;
          fixture.db.exec(left);
          if (rows !== "") fixture.db.exec(rows);
          yield* fixture.register("work", () => Effect.void);
          fixture.seal();
          expect([rows, schedulerTables(fixture).length > 0]).toEqual([rows, kept]);
        }
      }).pipe(Effect.scoped, Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("runs a job whose table a move writes into a running object", () =>
      Effect.gen(function* () {
        const source = yield* makeAlarmScheduler;
        const from = yield* source.register("work", (_: string) => Effect.void);
        source.seal();
        yield* from.schedule("a", { after: "1 second", payload: "moved" });

        const target = yield* makeAlarmScheduler;
        const delivered: Array<string> = [];
        const callback = yield* target.register("work", (payload: string) =>
          Effect.sync(() => void delivered.push(payload)),
        );
        target.seal();
        // It has looked, and found no tables.
        expect(yield* callback.getStatus("a")).toBeUndefined();
        for (let at: Move.SqlCursor | null = null; ;) {
          const page: Move.SqlPage = yield* Move.sqlPage(source.raw.storage, at);
          yield* Move.putSql(target.raw.storage, page);
          if (page.next === null) break;
          at = page.next;
        }
        yield* Move.rearm(target.raw.storage, null);
        yield* target.fire;
        expect(delivered).toEqual(["moved"]);
      }).pipe(Effect.scoped, Effect.provide(RuntimeContext.phantom)),
    );

    it.effect("indexes jobs by when they are due once there are many", () =>
      Effect.gen(function* () {
        const fixture = yield* makeAlarmScheduler;
        const callback = yield* fixture.register("many", () => Effect.void);
        fixture.seal();
        for (let index = 0; index < 100; index++) {
          yield* callback.schedule(`${index}`, { after: `${100 - index} seconds`, payload: null });
        }
        expect(schedulerTables(fixture)).toContain("idx_alchemy_alarm_callbacks_run_at");
        expect(fixture.alarm! - (yield* Clock.currentTimeMillis)).toBe(1_000);
      }).pipe(Effect.provide(RuntimeContext.phantom)),
    );

    for (const [label, schedule] of [
      ["an unparsable cron expression", { cron: "every morning", payload: null }],
      ["an unknown time zone", { cron: "0 9 * * *", timeZone: "Mars/Olympus", payload: null }],
      ["a zero interval", { every: 0, payload: null }],
      ["two times", { after: "1 second", every: "1 minute", payload: null } as never],
    ] as const) {
      it.effect(`rejects a recurring schedule with ${label}`, () =>
        Effect.gen(function* () {
          const fixture = yield* makeAlarmScheduler;
          const callback = yield* fixture.register("tick", (_: null) => Effect.void);
          fixture.seal();
          const error = yield* Effect.flip(callback.schedule("a", schedule));
          expect(error._tag).toBe("CallbackError");
          expect(yield* callback.getStatus("a")).toBeUndefined();
        }).pipe(Effect.provide(RuntimeContext.phantom)),
      );
    }
  },
);
