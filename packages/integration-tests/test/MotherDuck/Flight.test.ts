import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:flight", "live"];

const source = (text: string) => `def main():\n    print("${text}")\n`;

/** A source longer than one read of 100,000 characters, ending in `tail`. */
const long = (tail: string) =>
  `${source("long")}${"# padding padding padding padding padding padding\n".repeat(2400)}# ${tail}\n`;

/** Midnight UTC on 29 February: it fires once every four years, next in 2028. */
const leapDay = "0 0 29 2 *";
/** 00:05 UTC on 29 February. */
const leapDayLater = "5 0 29 2 *";

const read = (id: string) => SDK.Mcp.getFlight({ id, content_limit: 1 });

const exists = (id: string) =>
  read(id).pipe(
    Effect.as(true),
    Effect.catchTag("FlightNotFound", () => Effect.succeed(false)),
  );

/**
 * A Flight is retained by default, so a test deletes the ones its own
 * deploys made. `remove` refuses any id a deploy of this test did not
 * return through `track`; tracked Flights still present when the test
 * ends, pass or fail, are removed by a finalizer.
 */
const testFlights = Effect.gen(function* () {
  const deployed = new Set<string>();

  const remove = (id: string) =>
    Effect.gen(function* () {
      if (!deployed.has(id)) {
        return yield* Effect.die(
          new Error(`refusing to delete Flight ${id}: not created by this test`),
        );
      }
      yield* SDK.Mcp.deleteFlight({ id }).pipe(
        Effect.catchTag("FlightNotFound", () => Effect.void),
      );
      deployed.delete(id);
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...deployed], remove, { discard: true }).pipe(Effect.ignore),
  );

  return {
    /** Record a Flight a deploy of this test returned. */
    track: <A extends { readonly id: string }>(flight: A): A => {
      deployed.add(flight.id);
      return flight;
    },
    remove,
  };
});

test.provider(
  "a Flight is created, versioned, renamed, scheduled, and survives destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const flights = yield* testFlights;
      const name = `alchemy-test ${yield* Stage} flight`;

      const program = (props: Partial<MotherDuck.FlightProps> & { sourceCode: string }) =>
        MotherDuck.Flight("Flight", { name, ...props });

      // Create, with no schedule.
      const first = source("one");
      const flight = flights.track(yield* stack.deploy(program({ sourceCode: first })));
      expect(flight.name).toBe(name);
      expect(flight.currentVersion).toBe(1);
      expect(flight.status).toBe("ACTIVE");
      expect(flight.scheduleStatus).toBeUndefined();
      const created = yield* SDK.Mcp.getFlight({ id: flight.id });
      expect(created.flight.flight_name).toBe(name);
      expect(created.flight.schedule_cron ?? undefined).toBeUndefined();
      expect(created.flight.version_info?.source_code).toBe(first);
      expect(created.flight.version_info?.requirements_txt).toBe("");
      expect(created.flight.version_info?.config).toEqual({});

      // Unchanged props plan no change.
      expect((yield* stack.plan(program({ sourceCode: first }))).resources.Flight?.action).toBe(
        "noop",
      );

      // New source publishes a version. This source spans two reads.
      const second = long("two");
      expect(second.length).toBeGreaterThan(100_000);
      const published = yield* stack.deploy(program({ sourceCode: second }));
      expect(published.id).toBe(flight.id);
      expect(published.currentVersion).toBe(2);
      const afterPublish = yield* read(flight.id);
      expect(afterPublish.flight.current_version).toBe(2);
      expect(afterPublish.flight.version_info?.source_read?.total_characters).toBe(second.length);

      // A new name renames the same Flight, and a schedule is added. The
      // stored source is compared in full, so neither publishes a version.
      const renamedName = `${name} renamed`;
      const scheduled = yield* stack.deploy(
        program({ name: renamedName, sourceCode: second, scheduleCron: leapDay }),
      );
      expect(scheduled.id).toBe(flight.id);
      expect(scheduled.name).toBe(renamedName);
      expect(scheduled.currentVersion).toBe(2);
      expect(scheduled.scheduleStatus).toBe("ACTIVE");
      const afterSchedule = yield* read(flight.id);
      expect(afterSchedule.flight.flight_name).toBe(renamedName);
      expect(afterSchedule.flight.schedule_cron).toBe(leapDay);
      expect(afterSchedule.flight.schedule_status).toBe("ACTIVE");
      expect(afterSchedule.flight.current_version).toBe(2);

      // A change past the first read is still a change. Config,
      // requirements and the runner settings travel with the version, and
      // the schedule moves in the same update.
      const third = long("three");
      const configured = yield* stack.deploy(
        program({
          sourceCode: third,
          scheduleCron: leapDayLater,
          requirementsTxt: "requests==2.32.3\n",
          config: { TARGET: "analytics" },
          maxRuntimeSec: 600,
          instanceType: "F4",
        }),
      );
      expect(configured.name).toBe(name);
      expect(configured.currentVersion).toBe(3);
      const afterConfigure = yield* SDK.Mcp.getFlight({ id: flight.id });
      expect(afterConfigure.flight.schedule_cron).toBe(leapDayLater);
      expect(afterConfigure.flight.schedule_status).toBe("ACTIVE");
      expect(afterConfigure.flight.version_info?.requirements_txt).toBe("requests==2.32.3\n");
      expect(afterConfigure.flight.version_info?.config).toEqual({ TARGET: "analytics" });
      expect(afterConfigure.flight.version_info?.max_runtime_sec).toBe(600);
      expect(afterConfigure.flight.version_info?.instance_type).toBe("F4");

      // Removing the schedule switches it off; leaving config and
      // requirements out clears them, and the runner settings stay.
      const unscheduled = yield* stack.deploy(program({ sourceCode: third }));
      expect(unscheduled.currentVersion).toBe(4);
      expect(unscheduled.scheduleStatus).toBe("DISABLED");
      const afterUnschedule = yield* SDK.Mcp.getFlight({ id: flight.id });
      expect(afterUnschedule.flight.schedule_status).toBe("DISABLED");
      expect(afterUnschedule.flight.version_info?.requirements_txt).toBe("");
      expect(afterUnschedule.flight.version_info?.config).toEqual({});
      expect(afterUnschedule.flight.version_info?.max_runtime_sec).toBe(600);
      expect(afterUnschedule.flight.version_info?.instance_type).toBe("F4");

      // A schedule switched on outside Alchemy is switched off again on
      // the next deploy, with no new version. Nothing in the props changed,
      // so the resource is forced through an update with a rename.
      yield* SDK.Mcp.updateFlight({ id: flights.track(flight).id, schedule_cron: leapDay });
      expect((yield* read(flight.id)).flight.schedule_status).toBe("ACTIVE");
      const reconciled = yield* stack.deploy(program({ name: renamedName, sourceCode: third }));
      expect(reconciled.currentVersion).toBe(4);
      expect(reconciled.scheduleStatus).toBe("DISABLED");
      expect((yield* read(flight.id)).flight.schedule_status).toBe("DISABLED");

      // The Flight never ran.
      expect((yield* SDK.Mcp.listFlightRuns({ id: flight.id })).runs).toEqual([]);

      // Destroy forgets the Flight and leaves it in MotherDuck.
      yield* stack.destroy();
      expect(yield* exists(flight.id)).toBe(true);

      // Nothing marks the Flight as ours, so the name is taken over only with adopt.
      const again = program({ name: renamedName, sourceCode: third });
      const refused = yield* stack.deploy(again).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);
      const adopted = yield* stack.deploy(again.pipe(adopt(true)));
      expect(adopted.id).toBe(flight.id);
      expect(adopted.currentVersion).toBe(4);

      yield* stack.destroy();
      yield* flights.remove(flight.id);
      expect(yield* exists(flight.id)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a source over 204,800 bytes is refused before MotherDuck is called",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy-test ${yield* Stage} flight too large`;

      const refused = yield* stack
        .deploy(MotherDuck.Flight("Flight", { name, sourceCode: "#".repeat(204_801) }))
        .pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) {
        expect(refused.failure).toBeInstanceOf(MotherDuck.FlightSourceTooLarge);
      }
      const { flights } = yield* SDK.Mcp.listFlights({ owner_only: true, limit: 50 });
      expect(flights.filter((flight) => flight.flight_name === name)).toEqual([]);

      yield* stack.destroy();
    }),
  { tags, timeout: 60_000 },
);

test.provider(
  "RemovalPolicy.destroy() deletes the Flight",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const flights = yield* testFlights;
      const name = `alchemy-test ${yield* Stage} flight destroyed`;

      const flight = flights.track(
        yield* stack.deploy(
          MotherDuck.Flight("Flight", { name, sourceCode: source("gone") }).pipe(
            RemovalPolicy.destroy(),
          ),
        ),
      );
      expect(yield* exists(flight.id)).toBe(true);

      yield* stack.destroy();
      expect(yield* exists(flight.id)).toBe(false);
    }),
  { tags, timeout: 60_000 },
);
