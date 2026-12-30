/**
 * An instance on a pool of its own, so a test can kill or stop its node
 * without touching any other fixture's calls. Its alarm handler records
 * the node running it; `arm`'s hangs on its first run and finishes on
 * every run after, and `armHeld`'s comes due while a transaction keeps it
 * from being claimed. `armRefused`'s comes due while the storage refuses
 * RivetKit's schedule writes, as an overloaded engine does, and `loseAlarm`
 * leaves an overdue alarm that nothing will fire. `failConstruction` makes
 * its next constructions fail. `writeUntilStopped` keeps
 * writing until its storage fails.
 */
import * as Rivet from "@alchemy.run/rivet";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Abandoned } from "./cluster.ts";

/** How many more times each instance's constructor fails on this node. */
const failures = new Map<string, number>();

export default class AbandonedAlarm extends Rivet.DurableObject<AbandonedAlarm>()(
  "AbandonedAlarm",
  { main: import.meta.url },
  Effect.gen(function* () {
    return Effect.gen(function* () {
      const state = yield* Rivet.DurableObjectState;
      // As when the engine refuses the first statement a constructor runs.
      const left = failures.get(state.id.name) ?? 0;
      if (left > 0) {
        failures.set(state.id.name, left - 1);
        return yield* Effect.die(new Error("construction refused"));
      }
      const read = (key: string) =>
        Effect.map(state.storage.get<number>(key), (value) => value ?? 0);
      const bump = (key: string) =>
        Effect.flatMap(read(key), (value) => state.storage.put(key, value + 1));
      // The container this runs on: Docker sets its hostname to its id.
      const node = Config.String("HOSTNAME").pipe(Effect.orElseSucceed(() => "unknown"));
      return {
        node: () => node,
        // Writes every 100ms until storage fails, then reports the failure as
        // data, as a Domain object reports a defect.
        writeUntilStopped: () =>
          Effect.gen(function* () {
            for (let i = 0; i < 300; i++) {
              const exit = yield* Effect.exit(state.storage.put("busy", i));
              if (Exit.isFailure(exit)) return { failed: Cause.pretty(exit.cause) };
              yield* Effect.sleep("100 millis");
            }
            return { failed: null };
          }),
        arm: () =>
          Effect.gen(function* () {
            yield* state.storage.put("hang", true);
            yield* state.storage.setAlarm((yield* Effect.sync(() => Date.now())) + 100);
          }),
        // RivetKit fires the alarm while the transaction holds storage, so
        // its handler can't claim it until the transaction ends.
        armHeld: () =>
          Effect.gen(function* () {
            yield* state.storage.setAlarm((yield* Effect.sync(() => Date.now())) + 100);
            yield* state.storage.transaction(Effect.sleep("25 seconds"));
          }),
        // SQLite refuses the next `times` schedules, then takes them again:
        // `FAIL` keeps the trigger's own update, so each refusal counts.
        armRefused: (times: number, transactional: boolean) =>
          Effect.gen(function* () {
            const { sql } = state.storage;
            const refuse = Effect.gen(function* () {
              yield* sql.exec("CREATE TABLE refusals (remaining INTEGER NOT NULL)");
              yield* sql.exec("INSERT INTO refusals VALUES (?)", times);
              yield* sql.exec(
                `CREATE TRIGGER refuse_schedule BEFORE INSERT ON _rivet_schedule_events
                 WHEN (SELECT remaining FROM refusals) > 0
                 BEGIN
                   UPDATE refusals SET remaining = remaining - 1;
                   SELECT RAISE(FAIL, 'schedule refused');
                 END`,
              );
            });
            const set = Effect.flatMap(
              Effect.sync(() => Date.now()),
              (now) => state.storage.setAlarm(now + 1_000),
            );
            // In a transaction, the schedule is written once that commits.
            if (transactional) {
              yield* refuse;
              yield* state.storage.transaction(set);
            } else {
              yield* set;
              yield* refuse;
            }
          }),
        // Sleep, and fail to construct the next `times` times: with an alarm
        // due by then, that is what wakes it.
        failConstruction: (times: number, alarm: boolean) =>
          Effect.gen(function* () {
            if (alarm) {
              yield* state.storage.setAlarm((yield* Effect.sync(() => Date.now())) + 5_000);
            }
            failures.set(state.id.name, times);
            yield* state.sleep();
          }),
        // An alarm two minutes overdue whose schedule is gone.
        loseAlarm: () =>
          Effect.gen(function* () {
            const now = yield* Effect.sync(() => Date.now());
            yield* state.storage.setAlarm(now + 600_000);
            yield* state.storage.sql.exec("DELETE FROM _rivet_schedule_events");
            yield* state.storage.sql.exec(
              "UPDATE _alchemy_meta SET value = json_set(value, '$.at', ?) WHERE key = 'alarm'",
              now - 120_000,
            );
          }),
        alarmState: () =>
          Effect.gen(function* () {
            return {
              runs: yield* read("runs"),
              done: yield* read("done"),
              node: (yield* state.storage.get<string>("node")) ?? null,
              alarm: yield* state.storage.getAlarm(),
            };
          }),
        alarm: () =>
          Effect.gen(function* () {
            yield* bump("runs");
            yield* state.storage.put("node", yield* node);
            // `arm`'s first run waits for its node to be killed.
            const hang = (yield* state.storage.get<boolean>("hang")) === true;
            if (hang && (yield* read("runs")) === 1) yield* Effect.sleep("10 minutes");
            yield* bump("done");
          }),
      };
    });
  }).pipe(Effect.provide(Abandoned)),
) {}
