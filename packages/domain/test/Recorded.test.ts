import * as Model from "@alchemy.run/domain/Model";
import type { StoredEvent } from "@alchemy.run/domain/Platform";
import { loose, probe, Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Careless, ClearSeat, Club, JoinClub, LeaveClub } from "./fixtures/Club.model.ts";
import { ClosePurse, DrawPurse, FillPurse, Kitty, OpenPurse } from "./fixtures/Kitty.model.ts";

// What a platform recorded is held to the model: the events each instance stored are
// folded through the model's own `evolve`, and its rules are held to every state on the
// way. Each run here is a real one, in memory, and what is checked is what it stored.

/** Run commands on a model for real, and give what every instance stored. */
const run = (model: never, commands: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const instances: Array<Verify.RecordedInstance> = [];
    const story = Story.make(model, {} as never) as unknown as (
      ...steps: ReadonlyArray<unknown>
    ) => Effect.Effect<void, unknown>;
    yield* story(
      loose,
      ...commands.map((command) => Story.when(command as never)),
      probe(({ internals, committed }) =>
        Effect.gen(function* () {
          for (const { aggregate, id } of committed()) {
            const store = internals.aggregates.get(aggregate)!;
            const events = (
              store.events ? yield* store.events(id) : []
            ) as ReadonlyArray<StoredEvent>;
            instances.push({ aggregate, id, events });
          }
        }),
      ),
    ).pipe(
      // A story ends by asking that every event was asserted: these assert none.
      Effect.catch((error) =>
        String(error).includes("committed events no step asserts")
          ? Effect.void
          : Effect.fail(error),
      ),
    );
    return instances;
  });

it.effect("what a model recorded is what the model says can be", () =>
  Effect.gen(function* () {
    const instances = yield* run(Kitty as never, [
      new OpenPurse({ id: "a", amount: 5 }),
      new FillPurse({ id: "a", amount: 2 }),
      new DrawPurse({ id: "a", amount: 7 }),
      new ClosePurse({ id: "a" }),
      new OpenPurse({ id: "b", amount: 1 }),
    ]);
    const report = yield* Verify.recorded(Kitty, { instances });
    expect(report).toMatchObject({
      model: "Kitty",
      instances: 2,
      events: 5,
      commands: 5,
      breaks: [],
    });
    expect(Verify.renderRecorded(report).split("\n")[2]).toBe(
      "  ✓ every event is one the model declares, and every rule held where each command ended",
    );
  }),
);

it.effect("an event that was changed where it is stored is found by the rule it breaks", () =>
  Effect.gen(function* () {
    const instances = yield* run(Kitty as never, [
      new OpenPurse({ id: "a", amount: 5 }),
      new DrawPurse({ id: "a", amount: 3 }),
    ]);
    // More was drawn than the purse held: no command the model takes records that.
    const tampered = instances.map((instance) => ({
      ...instance,
      events: instance.events.map((row) =>
        (row.event as { _tag: string })._tag === "PurseDrawn"
          ? { ...row, event: { ...(row.event as object), amount: 9 } }
          : row,
      ),
    }));
    const report = yield* Verify.recordedReport(Kitty, { instances: tampered });
    expect(report.breaks.map((found) => [found.kind, found.rule])).toEqual([
      ["model", "Kitty.PurseNeverOverdrawn"],
      ["model", "Kitty.PurseDrawsNoMoreThanFills"],
    ]);
    const failed = yield* Effect.flip(Verify.recorded(Kitty, { instances: tampered }));
    expect(failed.message).toContain(
      "✗ Kitty.PurseNeverOverdrawn does not hold of what was recorded",
    );
    // As it was stored, it holds.
    expect((yield* Verify.recordedReport(Kitty, { instances })).breaks).toEqual([]);
  }),
);

it.effect("an event the model does not declare, or no longer reads, is named", () =>
  Effect.gen(function* () {
    const [purse] = yield* run(Kitty as never, [new OpenPurse({ id: "a", amount: 5 })]);
    const first = purse!.events[0]!;
    const report = yield* Verify.recordedReport(Kitty, {
      instances: [
        // One the aggregate has no event of.
        { ...purse!, id: "x", events: [{ ...first, event: { _tag: "PurseStolen" } }] },
        // One whose schema does not read what is stored: an amount below nothing.
        { ...purse!, id: "y", events: [{ ...first, event: { _tag: "PurseOpened", amount: -1 } }] },
        // One stored twice.
        { ...purse!, id: "z", events: [first, first] },
        // One of an aggregate the model does not have.
        { aggregate: "Vault", id: "v", events: [] },
      ],
    });
    expect(report.breaks.map((found) => found.said)).toEqual([
      'Purse/x holds event 1, "PurseStolen", which Purse does not declare',
      'Purse/y holds event 1, which the schema of PurseOpened does not read: {"_tag":"PurseOpened","amount":-1}',
      "Purse/z holds event 1 after event 1: its events are not in the order they were recorded",
      "Vault/v is of an aggregate Kitty does not have",
    ]);
    // What an instance comes to is not known, so nothing is said of the model's own rules.
    expect(report.left.at(-1)).toContain("the model's own rules and relations");
  }),
);

it.effect("a relation is held to every choice of the instances recorded", () =>
  Effect.gen(function* () {
    const kept = yield* run(Club as never, [
      new JoinClub({ member: "ann", seat: "one" }),
      new JoinClub({ member: "bob", seat: "two" }),
      new LeaveClub({ member: "ann", seat: "one" }),
    ]);
    expect((yield* Verify.recorded(Club, { instances: kept })).breaks).toEqual([]);

    // The careless club clears a seat from under its member: the two no longer agree, and
    // what it recorded says so.
    const broken = yield* run(Careless as never, [
      new JoinClub({ member: "ann", seat: "one" }),
      new ClearSeat({ seat: "one" }),
    ]);
    const report = yield* Verify.recordedReport(Careless, { instances: broken });
    expect(report.breaks).toEqual([
      {
        kind: "relation",
        rule: "Careless.AMemberIsInTheirSeat",
        said: "Careless.AMemberIsInTheirSeat does not hold of Member/ann and Seat/one",
      },
    ]);
  }),
);

it.effect("what a platform stored of the instances named is read where the model is built", () =>
  Effect.gen(function* () {
    const commands = [
      new OpenPurse({ id: "a", amount: 5 }),
      new FillPurse({ id: "a", amount: 2 }),
      new OpenPurse({ id: "b", amount: 1 }),
    ];
    const byHand = yield* run(Kitty as never, commands);
    // The same run, read with `Verify.stored` from inside it.
    let read: ReadonlyArray<Verify.RecordedInstance> = [];
    let unknown = "";
    const story = Story.make(Kitty as never, {} as never) as unknown as (
      ...steps: ReadonlyArray<unknown>
    ) => Effect.Effect<void, unknown>;
    yield* story(
      loose,
      ...commands.map((command) => Story.when(command as never)),
      probe(({ internals }) =>
        Effect.gen(function* () {
          const here = Effect.provideService(Model.Internals, internals);
          read = yield* Verify.stored({ Purse: ["a", "b"] }).pipe(here);
          unknown = yield* Verify.stored({ Wallet: ["a"] }).pipe(
            here,
            Effect.flip,
            Effect.map((error) => error.message),
          );
        }).pipe(Effect.mapError(String)),
      ),
    ).pipe(
      Effect.catch((error) =>
        String(error).includes("committed events no step asserts")
          ? Effect.void
          : Effect.fail(error),
      ),
    );
    const told = (instances: ReadonlyArray<Verify.RecordedInstance>) =>
      instances.map((one) => [one.aggregate, one.id, one.events.map((each) => each.event)]);
    expect(told(read)).toEqual(told(byHand));
    expect(read.map((one) => one.events.length)).toEqual([2, 1]);
    expect(unknown).toBe("Wallet is not an aggregate of the model: it has Purse");
    // And it is what `recorded` takes.
    expect((yield* Verify.recorded(Kitty, { instances: read })).breaks).toEqual([]);
  }),
);
