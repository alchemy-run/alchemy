import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Garage, GarageApi, Odometer } from "./fixtures/Odometer.model.ts";
import { Pacer, Paces, PacesApi, Stride, Strides, StridesApi } from "./fixtures/Stride.model.ts";

const source = new URL("./fixtures/Stride.model.ts", import.meta.url);

/**
 * Every way of proving but the one that has the solver find what a rule rests on: what a
 * rule that no step keeps says of itself is said where that one is not tried, or finds
 * nothing.
 */
const STEPS = [
  "own",
  "relations",
  "whole",
  "each",
  "across",
  "tally",
  "earned",
  "settled",
  "kinds",
  "decisions",
];

interface Levels {
  readonly evolve: Record<
    string,
    (state: { level: number }, event: { amount: number }) => { level: number }
  >;
  readonly invariants: Record<string, (state: { level: number }) => boolean>;
}

interface Definition {
  readonly evolve: Record<string, (state: { at: number }, event: unknown) => { at: number }>;
  readonly invariants: Record<string, (state: { at: number }) => boolean>;
}

it.effect(
  "a rule left checked says why it is not proved",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Strides, {
        source,
        apis: [StridesApi],
        proofs: true,
        depth: 1,
        passes: STEPS,
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      expect(report.unread ?? []).toEqual([]);

      // A rule every step keeps is proved, and has nothing to say.
      expect(rules["Stride.NeverBehind"]).toEqual({
        name: "Stride.NeverBehind",
        kind: "aggregate",
        standing: "proved",
      });

      // One a step does not keep by itself names the command, and a state it breaks from.
      const open = rules["Stride.NeverOnFive"]!;
      expect(open.standing).toBe("checked");
      expect(open.unproved?.split("\n")).toEqual([
        "Step is not shown to keep it",
        'from a state with at = 3, by a command with id = ""',
        "the rules proved allow that state: it need not be one that is reached",
      ]);
      // The same as data: see `NativeFeedback.test.ts`.
      expect(open.why).toMatchObject({ reason: "not-inductive", by: "Step", state: { at: 3 } });
      // The state it names is one the real code breaks the rule from, and that holds it.
      const at = Number(/a state with at = (-?\d+)/.exec(open.unproved!)![1]);
      const real = (Stride as unknown as { readonly definition: Definition }).definition;
      expect(real.invariants.NeverOnFive!({ at })).toBe(true);
      expect(real.invariants.NeverOnFive!(real.evolve.Stepped!({ at }, {}))).toBe(false);

      // One a proof does not follow says where it stops: here in the rule, which asks how
      // long a text is.
      expect(rules["Tag.NeverLong"]).toMatchObject({
        name: "Tag.NeverLong",
        kind: "aggregate",
        standing: "checked",
        unproved:
          "the proof is not followed through the rule: line 43, `.length` is something only a search runs",
        why: { reason: "not-followed" },
      });

      // With no proofs asked for, nothing is said of why there is none.
      const searched = yield* Native.check(Strides, {
        source,
        apis: [StridesApi],
        proofs: false,
        depth: 1,
      });
      expect(searched.rules.filter((rule) => rule.unproved !== undefined)).toEqual([]);

      // A verification says it under the rule.
      const rendered = Verify.render(
        yield* Verify.report(Strides, { source, apis: [StridesApi], depth: 1, passes: STEPS }),
      );
      expect(rendered).toContain(
        '      ▸ fails from  at = 3, by Step with id = "", where it records Stepped',
      );
      expect(rendered).toContain("      the proof is not followed through the rule");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

interface Miles {
  readonly evolve: Record<string, (state: { miles: number }, event: unknown) => { miles: number }>;
  readonly transitions: Record<
    string,
    (step: { before: { miles: number }; after: { miles: number } }) => boolean
  >;
}

it.effect(
  "told to be strict, a rule is not proved of whole numbers a step can take past the ones held exactly",
  () =>
    Effect.gen(function* () {
      const garage = new URL("./fixtures/Odometer.model.ts", import.meta.url);
      // A drive is of any whole number of miles, so drives take the odometer past what
      // JavaScript holds exactly, where one more mile does not move it. No proof is had of
      // such a number, and the search is given the most that is exact: it breaks the rule,
      // by commands the real code rounds on too. The meter that stops at a thousand is proved.
      const strict = yield* Native.check(Garage, {
        source: garage,
        apis: [GarageApi],
        proofs: true,
        strict: true,
      });
      expect(strict.unread ?? []).toEqual([]);
      expect(strict.refuted ?? []).toEqual([]);
      expect(strict.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["Odometer.ADriveMoves", "broken"],
        ["Trip.AHopMoves", "proved"],
      ]);
      const drives = strict.rules[0]!.trace!.map(
        (step) => (JSON.parse(step.slice(step.indexOf("{"))) as { readonly by: number }).by,
      );
      expect(drives).toContain(Number.MAX_SAFE_INTEGER);
      // The real code, on the same drives: the last one leaves the odometer where it was.
      const meter = (Odometer as unknown as { readonly definition: Miles }).definition;
      let driven = { miles: 0 };
      const moved: Array<boolean> = [];
      for (const drive of drives) {
        const after = meter.evolve.Drove!(driven, { by: drive });
        moved.push(meter.transitions.ADriveMoves!({ before: driven, after }));
        driven = after;
      }
      expect(moved.at(-1)).toBe(false);

      // Told to take whole numbers as exact, it is proved, and says what that leans on.
      const report = yield* Native.check(Garage, {
        source: garage,
        apis: [GarageApi],
        proofs: true,
        exact: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual([
        ["Odometer.ADriveMoves", "proved"],
        ["Trip.AHopMoves", "proved"],
      ]);
      expect(report.assumed).toHaveLength(1);
      const said = report.assumed![0]!;
      expect(said).toMatch(
        /^the whole numbers Odometer holds stay ones JavaScript holds exactly, none past 9007199254740991: Drive is not shown to keep them so, from a state with miles = \d+, by a command with id = "[^"]*", by = \d+$/,
      );
      const [, miles, by] = /miles = (\d+), by a command with .*by = (\d+)$/.exec(said)!;
      expect(BigInt(miles!) + BigInt(by!) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
      // The real code, from there: the drive leaves a number that is not held exactly, and
      // one more mile from it does not move, which is what the rule proved says never is.
      const real = (Odometer as unknown as { readonly definition: Miles }).definition;
      const past = real.evolve.Drove!({ miles: Number(miles) }, { by: Number(by) });
      expect(Number.isSafeInteger(past.miles)).toBe(false);
      const stuck = { miles: 2 ** 53 };
      expect(
        real.transitions.ADriveMoves!({
          before: stuck,
          after: real.evolve.Drove!(stuck, { by: 1 }),
        }),
      ).toBe(false);

      // Told neither, the same is proved, and the one rule that leans on it says so: the
      // meter that stops at a thousand does not.
      const default_ = yield* Native.check(Garage, {
        source: garage,
        apis: [GarageApi],
        proofs: true,
      });
      expect(default_.rules.map((rule) => [rule.name, rule.standing, rule.given])).toEqual([
        ["Odometer.ADriveMoves", "proved", "exact-numbers"],
        ["Trip.AHopMoves", "proved", undefined],
      ]);
      // It says which command, and what would show it.
      expect(default_.assumed).toEqual([
        `${said}: to have it shown, say the most Drive is given (\`Schema.isLessThanOrEqualTo\`, at most 4294967296), or refuse in \`decide\` what would take one past a limit`,
      ]);
      expect(
        Verify.render(yield* Verify.report(Garage, { source: garage, apis: [GarageApi] })),
      ).toContain(
        "✓ Odometer.ADriveMoves: proved, of every state and every input, while whole numbers stay below 2^53",
      );

      // With no proofs there is nothing taken for granted, and nothing said.
      const searched = yield* Native.check(Garage, {
        source: garage,
        apis: [GarageApi],
        proofs: false,
        depth: 1,
      });
      expect(searched.assumed).toBeUndefined();

      // A verification lists it with what it assumes.
      const rendered = Verify.render(
        yield* Verify.report(Garage, { source: garage, apis: [GarageApi], exact: true }),
      );
      expect(rendered.slice(rendered.indexOf("Assumed"))).toContain(`  - ${said}`);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "what the solver answered is kept, and a question is asked of it once",
  () =>
    Effect.gen(function* () {
      const cache = fs.mkdtempSync(path.join(os.tmpdir(), "symbolic-answers-"));
      const check = (model: typeof Strides | typeof Garage, api: never, file: string) =>
        Native.check(model, {
          source: new URL(`./fixtures/${file}.model.ts`, import.meta.url),
          apis: [api],
          proofs: true,
          depth: 1,
          cache,
        });
      const first = yield* check(Strides, StridesApi as never, "Stride");
      expect(first.questions!.asked).toBeGreaterThan(0);
      expect(first.questions!.solved).toBeGreaterThan(0);
      expect(first.questions!.solved).toBeLessThanOrEqual(first.questions!.asked);
      // The same model again: every question is one it kept the answer to, and it says the
      // same of every rule.
      const again = yield* check(Strides, StridesApi as never, "Stride");
      expect(again.questions).toEqual({ asked: first.questions!.asked, solved: 0 });
      expect(again.rules).toEqual(first.rules);
      // Another model asks other questions: what is kept answers none of them wrongly.
      const other = yield* check(Garage, GarageApi as never, "Odometer");
      const fresh = yield* Native.check(Garage, {
        source: new URL("./fixtures/Odometer.model.ts", import.meta.url),
        apis: [GarageApi],
        proofs: true,
        depth: 1,
        cache: false,
      });
      expect(other.questions!.solved).toBeGreaterThan(0);
      expect(other.rules).toEqual(fresh.rules);
      // A file cut off in the middle of a line, or with something else in it, is read past.
      fs.appendFileSync(path.join(cache, "answers"), "not an answer\n0123 1\n00ff");
      const mended = yield* check(Strides, StridesApi as never, "Stride");
      expect(mended.questions!.solved).toBe(0);
      expect(mended.rules).toEqual(first.rules);
      // With nothing kept, each run asks.
      const unkept = yield* Native.check(Strides, {
        source: new URL("./fixtures/Stride.model.ts", import.meta.url),
        apis: [StridesApi],
        proofs: true,
        depth: 1,
        cache: false,
      });
      expect(unkept.questions).toEqual(first.questions);
      fs.rmSync(cache, { recursive: true, force: true });
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule of the model, and one of an aggregate no proof follows, say why too",
  () =>
    Effect.gen(function* () {
      const shop = yield* Effect.promise(() => import("./fixtures/Shop.model.ts"));
      const report = yield* Native.check(shop.Shop, {
        source: new URL("./fixtures/Shop.model.ts", import.meta.url),
        apis: [shop.ShopApi],
        proofs: true,
        depth: 1,
      });
      const why = Object.fromEntries(
        report.rules.map((rule) => [rule.name, rule.unproved?.split("\n")]),
      );
      // A rule that joins two lists by id is proved of the one item under each id.
      expect(why.SpendIsTheTotal).toBeUndefined();
      // A rule of the model whose code a proof does not follow names the step, the line and
      // the code: what a rewrite leaves of the rows a projection was given is not followed.
      const journal = yield* Effect.promise(() => import("./fixtures/Journal.model.ts"));
      const logged = yield* Native.check(journal.Journal, {
        source: new URL("./fixtures/Journal.model.ts", import.meta.url),
        apis: [journal.JournalApi],
        proofs: true,
        depth: 1,
      });
      expect(
        logged.rules.find((rule) => rule.name === "EveryNoteIsLogged")?.unproved?.split("\n"),
      ).toEqual([
        "the proof is not followed through Redact: line 78, `.some(…)` is something only a search runs",
      ]);
      // One a step is not shown to keep names the command, and what it was sent.
      expect(why.NoOrderIsBig).toEqual([
        "Place is not shown to keep it",
        `from a state with total = 1, held = false, by a command with id = "!1!", total = ${shop.BIG}`,
        "the rules proved allow that state: it need not be one that is reached",
      ]);

      // Each rule names the command that it is not shown to keep, not another rule's.
      expect(why.NoOrderIsHeld?.[0]).toBe("Hold is not shown to keep it");
      expect(why.OnlyBigOrdersAreHeld?.[0]).toBe("Hold is not shown to keep it");

      // A rule made of choices is one question, whichever way each goes: it is proved, and
      // has nothing to say. `NativeTruths.test.ts` holds what is proved so to every state.
      const language = yield* Effect.promise(() => import("./fixtures/Language.model.ts"));
      const read = yield* Native.check(language.Language, {
        source: new URL("./fixtures/Language.model.ts", import.meta.url),
        apis: [language.LanguageApi],
        proofs: true,
        depth: 1,
      });
      const empty = read.rules.find((rule) => rule.name === "Page.AnEmptyTextIsFalse");
      expect([empty?.standing, empty?.unproved]).toEqual(["proved", undefined]);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "a search is given the numbers a failed proof names, and says whether they are reached",
  () =>
    Effect.gen(function* () {
      const bar = yield* Effect.promise(() => import("./fixtures/Brim.model.ts"));
      const options = {
        source: new URL("./fixtures/Brim.model.ts", import.meta.url),
        apis: [bar.BarApi],
      };
      // The pour that breaks the glass's rule is no number its code names, so a search
      // alone never pours it: the rule is false, and stands checked.
      const alone = yield* Native.check(bar.Bar, { ...options, proofs: false });
      expect(Object.fromEntries(alone.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        "Glass.ThreeGlassesAreNeverFiftySeven": "checked",
        "Clock.NeverSeven": "checked",
      });

      // A proof fails on a pour the solver works out. The search is given that number,
      // pours it, and breaks the rule for real.
      const report = yield* Native.check(bar.Bar, { ...options, passes: STEPS });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      const broken = rules["Glass.ThreeGlassesAreNeverFiftySeven"]!;
      expect(broken.standing).toBe("broken");
      expect(broken.trace).toEqual(['Pour {"_tag":"Pour","amount":19,"id":"glass-1"}']);
      // What it sent is said with the rest of what it tried.
      const tried = (
        report.tried as {
          commands: ReadonlyArray<{ name: string; fields: Record<string, ReadonlyArray<number>> }>;
        }
      ).commands.find((command) => command.name === "Pour")!;
      expect(tried.fields.amount).toContain(19);
      // The real code breaks it there too.
      const real = (bar.Glass as unknown as { readonly definition: Levels }).definition;
      expect(
        real.invariants.ThreeGlassesAreNeverFiftySeven!(
          real.evolve.Poured!({ level: 0 }, { amount: 19 }),
        ),
      ).toBe(false);

      // The clock's rule fails a proof from a count that is never reached. No command takes
      // a number to get there with, so the search finds nothing, and the rule says so.
      expect(rules["Clock.NeverSeven"]!.standing).toBe("checked");
      expect(rules["Clock.NeverSeven"]!.unproved!.split("\n")).toEqual([
        "Tick is not shown to keep it",
        'from a state with count = 5, by a command with id = ""',
        "the rules proved allow that state: it need not be one that is reached",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a rule no step keeps by itself is proved where the solver finds what it rests on",
  () =>
    Effect.gen(function* () {
      // The walker steps two at a time from nothing: it is never on five, and from three,
      // where it never stands either, a step comes to five. What the rule rests on is that
      // it is only ever on an even number, which nobody wrote. The solver finds it.
      const strides = yield* Native.check(Strides, { source, apis: [StridesApi], depth: 1 });
      const walked = Object.fromEntries(strides.rules.map((rule) => [rule.name, rule]));
      // It is proved, and says what the solver found: see `NativeFeedback.test.ts`.
      expect(walked["Stride.NeverOnFive"]).toMatchObject({
        name: "Stride.NeverOnFive",
        kind: "aggregate",
        standing: "proved",
        inferred: [{ aggregate: "Stride", from: "solver" }],
      });
      expect(strides.refuted ?? []).toEqual([]);
      // By that way alone, and by no other.
      const alone = yield* Native.check(Strides, {
        source,
        apis: [StridesApi],
        depth: 1,
        passes: ["own", "found"],
      });
      expect(alone.rules.find((rule) => rule.name === "Stride.NeverOnFive")?.standing).toBe(
        "proved",
      );
      // The real code never comes to five, however far it walks.
      const real = (Stride as unknown as { readonly definition: Definition }).definition;
      let at = { at: 0 };
      for (let step = 0; step < 100; step++) {
        expect(real.invariants.NeverOnFive!(at)).toBe(true);
        at = real.evolve.Stepped!(at, {});
      }

      // A walker that steps one at a time comes to a thousand, past where a search of three
      // commands goes.
      // Nothing holds at the start, is kept by every step and leaves a thousand out, so the
      // solver finds nothing, and the rule is not proved: it is checked, and says why.
      const paces = yield* Native.check(Paces, { source, apis: [PacesApi], depth: 3 });
      const paced = paces.rules.find((rule) => rule.name === "Pacer.NeverOnAThousand")!;
      expect(paced.standing).toBe("checked");
      expect(paced.unproved?.split("\n")[0]).toBe("Pace is not shown to keep it");
      expect(paces.refuted ?? []).toEqual([]);
      // A search with no end to how far it goes walks there, and breaks it.
      const far = yield* Native.check(Paces, { source, apis: [PacesApi] });
      expect(far.rules.find((rule) => rule.name === "Pacer.NeverOnAThousand")?.standing).toBe(
        "broken",
      );
      const pacer = (Pacer as unknown as { readonly definition: Definition }).definition;
      let on = { at: 0 };
      for (let step = 0; step < 1000; step++) on = pacer.evolve.Paced!(on, {});
      expect(pacer.invariants.NeverOnAThousand!(on)).toBe(false);

      // A clock that counts in twos and stops at twenty is never on seven: the same, with
      // a command that is refused past a count.
      const bar = yield* Effect.promise(() => import("./fixtures/Brim.model.ts"));
      const report = yield* Native.check(bar.Bar, {
        source: new URL("./fixtures/Brim.model.ts", import.meta.url),
        apis: [bar.BarApi],
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      expect(rules["Clock.NeverSeven"]).toBe("proved");
      // And a rule that is false is not found anything to rest on: it stands broken.
      expect(rules["Glass.ThreeGlassesAreNeverFiftySeven"]).toBe("broken");
      expect(report.refuted ?? []).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
