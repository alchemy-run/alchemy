import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Errands, ErrandsApi } from "./fixtures/Errand.model.ts";

// What the commands come to: each event a command says it records, each rejection it says
// it gives and each state an aggregate's schema names, with the shortest sequence that gets
// there. One that no sequence reaches needs more commands, or is never given.

const source = new URL("./fixtures/Errand.model.ts", import.meta.url);

/** Each outcome as a line, and whether a sequence reached it. */
const lines = (reached: Verify.Reach) =>
  reached.outcomes.map(
    (one) =>
      `${one.steps === undefined ? "–" : "✓"} ${one.aggregate}.${one.command} ${one.kind} ${one.tag}`,
  );

it.effect(
  "a report says what each command comes to, and what no sequence reaches",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Errands, { source, apis: [ErrandsApi], reach: true });
      const reached = report.reached!;
      expect(reached.depth).toBe(2);
      expect(reached.complete).toBe(true);
      // A depot shuts at its third knock, and two commands do not knock three times: what
      // only a shut depot gives is not reached. No command of the model asks again.
      expect(lines(reached)).toEqual([
        "✓ Depot.Knock records DepotKnocked",
        "✓ Depot.Take records DepotTook",
        "– Depot.Take rejects IsShut",
        "✓ Errand.Ask records ErrandAsked",
        "✓ Errand.Ask rejects AlreadyAsked",
        "✓ Errand.Finish records ErrandDone",
        "– Errand.GiveUp records ErrandGivenUp",
        "– Errand.AskAgain records ErrandAskedAgain",
      ]);
      // What a reaction sends is reached by the command that set it off, and the steps
      // of what reacted.
      expect(reached.outcomes.find((one) => one.tag === "DepotTook")?.steps).toEqual([
        'Ask {"_tag":"Ask","depot":"depot-1","id":"errandx-1"}',
        "  ↳ Runner",
        "  ↳ Run",
      ]);
      // A refusal is the last step of its sequence: the command that was refused.
      expect(reached.outcomes.find((one) => one.tag === "AlreadyAsked")?.steps).toEqual([
        'Ask {"_tag":"Ask","depot":"depot-1","id":"errandx-1"}',
        'Ask {"_tag":"Ask","depot":"depot-1","id":"errandx-1"}',
      ]);
      expect(
        reached.aggregates.map(
          (one) => `${one.steps === undefined ? "–" : "✓"} ${one.aggregate}.${one.tag}`,
        ),
      ).toEqual(["✓ Errand.New", "✓ Errand.Asked", "✓ Errand.Done", "– Errand.GivenUp"]);
      // A new instance is in its first state before any command.
      expect(reached.aggregates[0]?.steps).toEqual([]);
      expect(reached.dead).toEqual(["GiveUp", "AskAgain"]);
      // It is told, and fails nothing: the model's rules stand as they did.
      expect(Verify.verified(report)).toBe(true);
      expect(Verify.render(report)).toContain(
        [
          "What the commands come to: in every sequence of up to 2 commands",
          "  reached 5 of 8 outcomes",
          "  Depot.Knock → DepotKnocked",
        ].join("\n"),
      );
      expect(Verify.render(report)).toContain(
        [
          "  not reached in 2 commands: a longer sequence gets there, or the model never gives it",
          "    Depot.Take ✗ IsShut",
          "    Errand.GiveUp → ErrandGivenUp",
          "    Errand.AskAgain → ErrandAskedAgain",
          "  states reached: Errand.New, Errand.Asked, Errand.Done; not reached: Errand.GivenUp",
          "  never accepted: GiveUp, AskAgain: no sequence has them record an event",
        ].join("\n"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a longer sequence reaches what a short one does not, and what is never given stays unreached",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Errands, {
        source,
        apis: [ErrandsApi],
        reach: { depth: 4 },
      });
      const reached = report.reached!;
      expect(reached.depth).toBe(4);
      // Three knocks and an errand: the depot is shut, and the errand is given up.
      expect(lines(reached)).toEqual([
        "✓ Depot.Knock records DepotKnocked",
        "✓ Depot.Take records DepotTook",
        "✓ Depot.Take rejects IsShut",
        "✓ Errand.Ask records ErrandAsked",
        "✓ Errand.Ask rejects AlreadyAsked",
        "✓ Errand.Finish records ErrandDone",
        "✓ Errand.GiveUp records ErrandGivenUp",
        "– Errand.AskAgain records ErrandAskedAgain",
      ]);
      expect(reached.outcomes.find((one) => one.tag === "IsShut")?.steps?.length).toBeGreaterThan(
        4,
      );
      expect(reached.dead).toEqual(["AskAgain"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "nothing is said of what the commands come to where it is not asked",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Errands, { source, apis: [ErrandsApi] });
      expect(report.reached).toBeUndefined();
      expect(Verify.render(report)).not.toContain("What the commands come to");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
