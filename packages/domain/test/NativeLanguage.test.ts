import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Dials, DialsApi } from "./fixtures/Dial.model.ts";
import {
  Blot,
  Draft,
  Drafts,
  DraftsApi,
  EditDraft,
  Folios,
  FoliosApi,
  Language,
  LanguageApi,
  Page,
  ReadSheaf,
  Sheaf,
  Sheaves,
  SheavesApi,
  Stubs,
  StubsApi,
  WeighSheaf,
  WritePage,
} from "./fixtures/Language.model.ts";
import {
  Renamed,
  Renaming,
  RenamingApi,
  Spaced,
  Spacing,
  SpacingApi,
  Wind,
  WindAll,
} from "./fixtures/Spool.model.ts";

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
const notRun: Record<string, ReadonlyArray<string>> = {
  "the operator |": ["Page.ANumberHasBits"],
};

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

      const skipped = Object.values(notRun).flat();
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
        // A place in a list written out is one a proof reads too, and reads as JavaScript
        // does: past either end and between two there is nothing, which it proves.
        if (proofs) {
          for (const name of [
            "NoPlaceIsPastTheEnd",
            "NoPlaceIsBeforeTheStart",
            "NoPlaceIsBetweenTwo",
          ]) {
            expect(found[`Page.${name}`], name).toBe("proved");
          }
          expect(report.refuted ?? []).toEqual([]);
        }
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
        "Page.ANumberHasBits was not looked at: the engine does not run it, and says why above",
      );
      expect(Verify.render(verified)).toContain(
        "Page.ANumberHasBits is a rule the engine does not run: Language.model.ts:",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a handler the engine does not run fails the verification, and is not passed over",
  () =>
    Effect.gen(function* () {
      // The real code edits a draft to six marks, which breaks its rule.
      const draft = definitionOf(Draft);
      const edited = draft.evolve.DraftEdited!(
        draft.initial,
        draft.decide.EditDraft!(draft.initial, new EditDraft({ draftId: "d" }))[0],
      );
      expect(draft.invariants.HasFewMarks!(edited)).toBe(false);
      // The engine does not run the `try` they are counted in, so the command is never sent
      // and the rule is never broken. It says so, and the verification fails on it.
      const report = yield* Verify.report(Drafts, { source, apis: [DraftsApi] });
      expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["Draft.HasFewMarks", "checked"],
      ]);
      expect(report.unread).toHaveLength(1);
      expect(report.unread[0]).toContain("a statement the engine does not run: TryStatement");
      expect(Verify.verified(report)).toBe(false);
      expect(report.undone).toEqual([`not run: ${report.unread[0]}`]);
      const failed = yield* Effect.flip(Verify.model(Drafts, { source, apis: [DraftsApi] }));
      expect(failed._tag).toBe("NotVerified");
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a field read of nothing throws, as JavaScript does, and `?.` gives nothing",
  () =>
    Effect.gen(function* () {
      // The real code: one handler throws, and the other breaks the rule.
      const sheaf = definitionOf(Sheaf);
      expect(() =>
        sheaf.decide.ReadSheaf!(sheaf.initial, new ReadSheaf({ sheafId: "s" })),
      ).toThrow();
      const weighed = sheaf.evolve.SheafWeighed!(
        sheaf.initial,
        sheaf.decide.WeighSheaf!(sheaf.initial, new WeighSheaf({ sheafId: "s" }))[0],
      );
      expect(sheaf.invariants.IsNeverWeighed!(weighed)).toBe(false);

      const report = yield* Native.check(Sheaves, { source, apis: [SheavesApi], proofs: false });
      const rule = report.rules.find((one) => one.name === "Sheaf.IsNeverWeighed")!;
      // `note?.length ?? 0` is nothing where there is no note: the command goes through.
      expect(rule.standing).toBe("broken");
      expect(rule.trace!.map((step) => step.trim())).toEqual([
        'WeighSheaf {"_tag":"WeighSheaf","sheafId":"sheaf-1"}',
      ]);
      // `note!.length` throws: no length of `undefined` is recorded, and the report says it threw.
      expect(report.unread).toHaveLength(1);
      expect(report.unread![0]).toContain(".length read of null, which throws");
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "what a handler is given is what a real platform gives it, or it is not run",
  () =>
    Effect.gen(function* () {
      // How many events an instance has recorded is part of what `decide` is given: a dial
      // that sticks on its fourth turn does, though no turn changes its state.
      for (const proofs of [true, false]) {
        const report = yield* Native.check(Dials, {
          source: new URL("./fixtures/Dial.model.ts", import.meta.url),
          apis: [DialsApi],
          proofs,
        });
        const rule = report.rules.find((one) => one.name === "NoDialSticks")!;
        expect(rule.standing).toBe("broken");
        expect(rule.trace).toHaveLength(4);
      }
      // The id a command was sent with is given on a real platform, and not here. Read as
      // `undefined`, the stub would be stamped by nobody and its rule would stand.
      const stubs = yield* Native.check(Stubs, { source, apis: [StubsApi], proofs: false });
      expect(stubs.unread).toHaveLength(1);
      expect(stubs.unread![0]).toContain(
        ".commandId of what a handler is given, which the engine does not give one",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a state is what its schema keeps of what evolve gives: a field it does not declare is gone",
  () =>
    Effect.gen(function* () {
      // `evolve` gives the whole event, tag and all. A platform writes that down through the
      // state's schema, so a folio read back holds `signed` and `by`, in that order.
      for (const proofs of [true, false]) {
        const report = yield* Native.check(Folios, { source, apis: [FoliosApi], proofs });
        expect(report.unread ?? []).toEqual([]);
        expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
          ["Folio.HoldsOnlyWhatItsSchemaSays", proofs ? "proved" : "checked"],
        ]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a rule imported under another name, or read through a namespace, is the one the model runs",
  () =>
    Effect.gen(function* () {
      const spool = new URL("./fixtures/Spool.model.ts", import.meta.url);
      // The real code: two turns break the rule of each spool.
      for (const [aggregate, command, invariant] of [
        [Renamed, new Wind({ id: "s" }), "NeverUnwound"],
        [Spaced, new WindAll({ id: "s" }), "OneTurn"],
      ] as const) {
        const definition = definitionOf(aggregate);
        const [handler] = Object.values(definition.decide);
        const [evolve] = Object.values(definition.evolve);
        let state = definition.initial;
        for (let turn = 0; turn < 2; turn++) state = evolve!(state, handler!(state, command)[0]);
        expect(definition.invariants[invariant]!(state)).toBe(false);
      }
      // `import { OneTurn as NeverUnwound }`: the rule is `OneTurn`, not the `NeverUnwound`
      // the rules file declares beside it, which winding keeps.
      const renamed = yield* Native.check(Renaming, { source: spool, apis: [RenamingApi] });
      expect(renamed.unread ?? []).toEqual([]);
      expect(renamed.rules.find((one) => one.name === "Renamed.NeverUnwound")!.standing).toBe(
        "broken",
      );
      // `SpoolRules.OneTurn`: what the file read as a namespace declares.
      const spaced = yield* Native.check(Spacing, { source: spool, apis: [SpacingApi] });
      expect(spaced.unread ?? []).toEqual([]);
      expect(spaced.rules.find((one) => one.name === "Spaced.OneTurn")!.standing).toBe("broken");
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);
