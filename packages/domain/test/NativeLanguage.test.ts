import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Blot, Language, LanguageApi, Page, WritePage } from "./fixtures/Language.model.ts";

// The engine runs a model's code itself. Of each rule here the real code is asked first, and
// the engine has to say the same, or say it did not run the rule: never pass one it did not
// run, and never come to another answer.

const source = new URL("./fixtures/Language.model.ts", import.meta.url);

interface Definition {
  readonly initial: unknown;
  readonly decide: Record<string, (state: unknown, command: unknown) => ReadonlyArray<unknown>>;
  readonly evolve: Record<string, (state: unknown, event: unknown) => unknown>;
  readonly invariants: Record<string, (state: unknown) => boolean>;
}
const definitionOf = (aggregate: unknown): Definition =>
  (aggregate as { readonly definition: Definition }).definition;

/**
 * What the engine does not run yet, by what stops it. Each is reported, and none is passed:
 * a rule that leaves this list is one the engine now runs, and has to agree on.
 */
const notRun = {
  // `x = y`, `x += y` and `x++`: a name given another value.
  "an expression the engine does not run: AssignmentExpression": [
    "Page.ASwitchRunsOnThroughTheNextCase",
    "Page.ASwitchStopsAtABreak",
    "Page.ASwitchFallsBackToDefaultAndRunsOn",
    "Page.ASwitchMatchesAfterDefault",
    "Page.ALoopStopsAtABreak",
    "Blot.ASwitchStopsAtEachCase",
    "Blot.ADefaultRunsLast",
    "Blot.ALoopRunsToItsEnd",
  ],
  "a statement the engine does not run: ContinueStatement": ["Page.ALoopSkipsAtAContinue"],
  "a statement the engine does not run: ForStatement": ["Page.ALoopCountsUp"],
  "a statement the engine does not run: WhileStatement": ["Page.ALoopRunsWhileItHolds"],
  // `f(...list)`.
  "an expression the engine does not run: SpreadElement": ["Page.TheMostOfAList"],
  // A value a name takes where none is given: `(b = 1) =>`, `{ b = 1 }`, `[, c = 1]`.
  "which is not declared in the model's file": [
    "Page.AShorthandField",
    "Page.ANamedFieldAndTheRest",
    "Page.AListTakenApart",
    "Page.AShortListTakenApart",
    "Page.AnArgumentLeftOutTakesWhatItIsGiven",
    "Page.AnArgumentThatIsNotThereTakesItToo",
    "Page.TheRestOfTheArguments",
    "Blot.AnArgumentLeftOutIsNothing",
  ],
  // A list written into text.
  "a template that writes out something that is no text or number": [
    "Page.AnObjectKeepsTheOrderItWasWrittenIn",
    "Blot.AnObjectSortsItsKeys",
  ],
} as const;

it.effect(
  "the language is what JavaScript makes of it, and what the engine does not run it says",
  () =>
    Effect.gen(function* () {
      // The real code: every rule of a written page is true, and every rule of a blot false.
      const page = definitionOf(Page);
      const written = page.evolve.PageWritten!(
        page.initial,
        page.decide.WritePage!(page.initial, new WritePage({ pageId: "p" }))[0],
      );
      const truths = Object.keys(page.invariants).map((name) => `Page.${name}`);
      const falsehoods = Object.keys(definitionOf(Blot).invariants).map((name) => `Blot.${name}`);
      expect(truths.length).toBeGreaterThan(50);
      for (const [name, rule] of Object.entries(page.invariants)) {
        expect(rule(written), name).toBe(true);
      }
      for (const [name, rule] of Object.entries(definitionOf(Blot).invariants)) {
        expect(rule(written), name).toBe(false);
      }

      const skipped = Object.values(notRun).flat() as ReadonlyArray<string>;
      for (const proofs of [false, true]) {
        const report = yield* Native.check(Language, { source, apis: [LanguageApi], proofs });
        const found = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
        // Nothing true is broken, nothing false is passed, and what is not run is neither.
        expect(
          truths.filter((name) => !["checked", "proved", "skipped"].includes(found[name]!)),
          "true of JavaScript, and not of the engine",
        ).toEqual([]);
        expect(
          falsehoods.filter((name) => !["broken", "skipped"].includes(found[name]!)),
          "false of JavaScript, and not of the engine",
        ).toEqual([]);
        expect(
          report.rules
            .filter((rule) => rule.standing === "skipped")
            .map((rule) => rule.name)
            .sort(),
        ).toEqual([...skipped].sort());
        // Each rule it did not run is named, with what stopped it.
        for (const [what, rules] of Object.entries(notRun)) {
          for (const rule of rules) {
            expect(
              (report.unread ?? []).filter(
                (note) =>
                  note.startsWith(`${rule} is a rule the engine does not run: `) &&
                  note.includes(what),
              ),
              rule,
            ).toHaveLength(1);
          }
        }
        expect(report.unread).toHaveLength(skipped.length);
      }

      // A verification does not pass a rule it did not run.
      const verified = yield* Verify.report(Language, { source, apis: [LanguageApi] });
      expect(Verify.verified(verified)).toBe(false);
      expect(verified.undone).toContain(
        "Page.ALoopCountsUp was not looked at: the engine does not run it, and says why above",
      );
      expect(Verify.render(verified)).toContain(
        "Page.ALoopCountsUp is a rule the engine does not run: Language.model.ts:",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
