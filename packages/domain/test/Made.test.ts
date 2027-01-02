import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Gauge, Plate, Satchel } from "./fixtures/Gauge.model.ts";
import { ChargingLive, Till, Tollgates, TollgatesApi } from "./fixtures/Tollgate.model.ts";

// What schemas and the library make, as `Verify.aggregate` and `Verify.replay` read it.

it.live(
  "a state its schema makes is read with what the schema fills in, by commands of an id held to a pattern",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.aggregate(Gauge);
      expect(report.undone).toEqual([]);
      expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["NeverPastAThousand", "proved"],
        ["AStartedGaugeReadsNothing", "proved"],
      ]);
      // Each command was sent to the real code, by an id its schema takes.
      expect(report.explored.outcomes.every((outcome) => outcome.story !== undefined)).toBe(true);
      expect(report.explored.outcomes[0]?.story?.[0]?.command).toMatchObject({
        serial: expect.stringMatching(/^G-[0-9]{4}$/),
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.live(
  "a guard whose schema has a check that is not read proves nothing",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.aggregate(Plate).pipe(
        Effect.catchTag("NotVerified", (failed) => Effect.succeed(failed.report)),
      );
      const rule = report.rules.find((rule) => rule.name === "IsWellNamed");
      expect(rule?.standing).not.toBe("proved");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.live(
  "a hash map an aggregate starts with is one to the search",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.aggregate(Satchel);
      expect(report.undone).toEqual([]);
      expect(report.rules.map((rule) => rule.standing)).toEqual(["checked"]);
      expect(report.explored.outcomes.every((outcome) => outcome.story !== undefined)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.live(
  "a story replayed runs at the time it records, and is answered with the rejection itself",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.replay(Tollgates, {
        apis: [TollgatesApi],
        story: Story.make(Tollgates, { layer: ChargingLive, stub: [Till] }),
      });
      expect(report.undone).toEqual([]);
      expect(report.runs.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
