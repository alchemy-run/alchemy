import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// The language as JavaScript runs it. Every rule of `Page` is true of a written page when
// the real code runs, and every rule of `Blot` is false: the engine says the same of each,
// or says it did not run the rule.

const Marks = {
  list: Schema.Array(Schema.Number),
  words: Schema.Array(Schema.String),
  none: Schema.Array(Schema.Number),
  text: Schema.String,
  empty: Schema.String,
  nothing: Schema.NullOr(Schema.Number),
  zero: Schema.Number,
  one: Schema.Number,
  pair: Schema.Struct({ b: Schema.Number, a: Schema.Number }),
};

const marks = () => ({
  list: [3, 1, 2],
  words: ["b", "a", "c"],
  none: [],
  text: "Hello World",
  empty: "",
  nothing: null,
  zero: 0,
  one: 1,
  pair: { b: 1, a: 2 },
});

/** A pair whose fields may not be there, as far as its type says: one written before it is not an error. */
const some = (pair: {
  readonly a: number;
  readonly b: number;
}): { readonly a?: number; readonly b?: number } => pair;

/** The first case that matches runs on through the ones after it. */
const band = (n: number): string => {
  let out = "";
  switch (n) {
    // @ts-expect-error it runs on into the next case, which is what is asked of the engine
    case 1:
      out = out + "one";
    case 2:
      out = out + "two";
      break;
    // @ts-expect-error and so does this one
    default:
      out = out + "many";
    case 3:
      out = out + "three";
  }
  return out;
};

/** Adds up a list until it meets a number past two. */
const until = (list: ReadonlyArray<number>): number => {
  let sum = 0;
  for (const item of list) {
    if (item > 2) break;
    sum = sum + item;
  }
  return sum;
};

/** Skips what is odd. */
const evens = (list: ReadonlyArray<number>): number => {
  let sum = 0;
  for (const item of list) {
    if (item % 2 === 1) continue;
    sum += item;
  }
  return sum;
};

const counted = (most: number): number => {
  let count = 0;
  for (let at = 0; at < most; at++) count += at;
  return count;
};

const halved = (from: number): number => {
  let left = from;
  let steps = 0;
  while (left > 1) {
    left = left / 2;
    steps++;
  }
  return steps;
};

const given = (a: number, b = a + 1, ...rest: ReadonlyArray<number>): number => a + b + rest.length;

const adder = (by: number) => (to: number) => to + by;

const firstOf = ([first, , third = 9, ...rest]: ReadonlyArray<number>): number =>
  first! + third + rest.length;

const named = ({ a, b: other = 7, ...rest }: { a: number; b?: number; c?: number }): number =>
  a + other + Object.keys(rest).length;

const early = (n: number): string => {
  if (n > 1) return "big";
  else if (n === 1) return "one";
  return "small";
};

export class PageWritten extends Domain.Event("PageWritten", Marks) {}
export class WritePage extends Domain.Command("WritePage", {
  input: { pageId: Schema.String },
  events: [PageWritten],
}) {}

const State = Schema.Struct({ written: Schema.Boolean, ...Marks });
const blank = {
  written: false,
  list: [],
  words: [],
  none: [],
  text: "",
  empty: "",
  nothing: null,
  zero: 0,
  one: 0,
  pair: { b: 0, a: 0 },
};

/** Every rule is true of a written page in JavaScript. */
export class Page extends Domain.Aggregate("Page", {
  id: Schema.String,
  state: State,
  initial: blank,
  commands: [WritePage],
  keyOf: (cmd) => cmd.pageId,
  decide: { WritePage: () => [new PageWritten(marks())] },
  evolve: { PageWritten: (_, event) => ({ ...event, written: true }) },
  invariants: {
    // What counts as true, and what `||`, `&&` and `??` give.
    AnEmptyTextIsFalse: (p) => !p.written || (p.empty ? 1 : 2) === 2,
    ATextOfNoughtIsTrue: (p) => !p.written || (`${p.zero}` ? 1 : 2) === 1,
    AnEmptyListIsTrue: (p) => !p.written || (p.none ? 1 : 2) === 1,
    AnObjectIsTrue: (p) => !p.written || (p.pair ? 1 : 2) === 1,
    NothingIsFalse: (p) => !p.written || (p.nothing ? 1 : 2) === 2,
    OrGivesTheFirstThatIsTrue: (p) => !p.written || (p.zero || p.empty || "x") === "x",
    OrGivesTheLastWhereNoneIs: (p) => !p.written || (p.zero || p.empty) === "",
    AndGivesTheFirstThatIsFalse: (p) => !p.written || (p.one && p.zero && "x") === 0,
    AndGivesTheLastWhereAllAre: (p) => !p.written || (p.one && "x") === "x",
    CoalesceKeepsWhatIsFalse: (p) => !p.written || ((p.zero ?? 5) === 0 && (p.empty ?? "x") === ""),
    CoalesceLeavesNothing: (p) => !p.written || ((p.nothing ?? 5) === 5 && (p.list[9] ?? 5) === 5),
    NotTurnsAround: (p) => !p.written || (!p.empty && !!p.text && !p.nothing && !!p.none),
    NothingIsNotWhatIsNotThere: (p) =>
      !p.written || (p.nothing !== undefined && p.list[9] !== null),
    WhatIsNotThereIsItself: (p) => !p.written || p.list[9] === undefined,
    // A place in a list written out: only a whole number from nought up to its length is one.
    NoPlaceIsPastTheEnd: (p) => !p.written || [1, 2][5] === undefined,
    NoPlaceIsBeforeTheStart: (p) => !p.written || [1, 2][-1] === undefined,
    NoPlaceIsBetweenTwo: (p) => !p.written || [1, 2][0.5] === undefined,
    AChainStopsAtNothing: (p) => !p.written || p.words[9]?.length === undefined,
    AConditionalPicksOne: (p) => !p.written || (p.one > p.zero ? "a" : "b") === "a",

    // Objects.
    AnObjectKeepsTheOrderItWasWrittenIn: (p) =>
      !p.written || `${Object.keys({ b: p.one, a: p.zero })}` === "b,a",
    AnObjectListsItsValuesInOrder: (p) => !p.written || Object.values({ z: 1, y: p.zero })[0] === 1,
    AnObjectListsItsEntriesInOrder: (p) =>
      !p.written || Object.entries({ z: 1, y: p.zero })[1]![0] === "y",
    AnObjectHasAsManyKeysAsNames: (p) =>
      !p.written || Object.keys({ a: 1, ...some(p.pair) }).length === 2,
    ALaterFieldWins: (p) => !p.written || { a: 1, ...some(p.pair) }.a === 2,
    AnEarlierSpreadLoses: (p) => !p.written || { ...{ a: 2 }, a: p.one }.a === 1,
    ASpreadKeepsTheRest: (p) => !p.written || { ...p.pair, a: 9 }.b === 1,
    AFieldThatIsNotThere: (p) => !p.written || (p.pair as { c?: number }).c === undefined,
    AFieldByName: (p) => !p.written || (p.pair as Record<string, number>)["a"] === 2,
    AComputedName: (p) => !p.written || { ["k" + p.one]: 5 }.k1 === 5,
    AShorthandField: (p) => !p.written || named({ a: p.one }) === 8,
    ANamedFieldAndTheRest: (p) => !p.written || named({ a: 1, b: 2, c: 3 }) === 4,

    // Lists.
    AListSpreadsInPlace: (p) => !p.written || [0, ...p.list, 9].length === 5,
    AListSpreadsInOrder: (p) => !p.written || [...p.list, ...p.none, 9][3] === 9,
    AListJoinsAnother: (p) => !p.written || p.list.concat([7], 8).length === 5,
    AListMaps: (p) => !p.written || p.list.map((item) => item * 2)[0] === 6,
    AListKeeps: (p) => !p.written || p.list.filter((item) => item > 1).length === 2,
    AListFindsTheFirst: (p) => !p.written || p.list.find((item) => item < 3) === 1,
    AListFindsNothing: (p) => !p.written || p.list.find((item) => item > 3) === undefined,
    AnEmptyListHasNoneAndAll: (p) =>
      !p.written || (!p.none.some((item) => item > 0) && p.none.every((item) => item > 0)),
    AListFlattensOneLevel: (p) =>
      !p.written || p.list.flatMap((item) => [item, [item]]).length === 6,
    AListAddsUp: (p) => !p.written || p.list.reduce((sum, item) => sum + item, 0) === 6,
    AListOfTextHoldsOne: (p) => !p.written || (p.words.includes("a") && !p.words.includes("z")),
    TheMostOfAList: (p) => !p.written || Math.max(...p.list) === 3,
    AListTakenApart: (p) => !p.written || firstOf(p.list) === 5,
    AShortListTakenApart: (p) => !p.written || firstOf([1]) === 10,

    // Text.
    ATextJoins: (p) => !p.written || p.text + "!" + p.empty === "Hello World!",
    ATextInATemplate: (p) => !p.written || `[${p.text}]${p.empty}` === "[Hello World]",
    ATextIsAsLongAsItIs: (p) => !p.written || p.text.length === 11,
    ATextIsOrdered: (p) => !p.written || ("apple" < "banana" && "a" < "aa" && !("b" < "a")),

    // Functions and statements.
    ASwitchRunsOnThroughTheNextCase: (p) => !p.written || band(p.one) === "onetwo",
    ASwitchStopsAtABreak: (p) => !p.written || band(2) === "two",
    ASwitchFallsBackToDefaultAndRunsOn: (p) => !p.written || band(7) === "manythree",
    ASwitchMatchesAfterDefault: (p) => !p.written || band(3) === "three",
    ALoopStopsAtABreak: (p) => !p.written || until([1, 2, 3, 1]) === 3,
    ALoopSkipsAtAContinue: (p) => !p.written || evens([1, 2, 3, 4]) === 6,
    ALoopCountsUp: (p) => !p.written || counted(4) === 6,
    ALoopRunsWhileItHolds: (p) => !p.written || halved(8) === 3,
    AnArgumentLeftOutTakesWhatItIsGiven: (p) => !p.written || given(p.one) === 3,
    AnArgumentThatIsNotThereTakesItToo: (p) => !p.written || given(1, undefined) === 3,
    TheRestOfTheArguments: (p) => !p.written || given(1, 2, 3, 4) === 5,
    AFunctionKeepsWhatItWasMadeWith: (p) => !p.written || adder(2)(p.one) === 3,
    // What the engine does not run: it says so, and the rule is not passed.
    ATextIsText: (p) => !p.written || typeof p.text === "string",
    AFunctionReturnsEarly: (p) =>
      !p.written || early(2) + early(p.one) + early(p.zero) === "bigonesmall",
  },
}) {}

export class PageBlotted extends Domain.Event("PageBlotted", Marks) {}
export class BlotPage extends Domain.Command("BlotPage", {
  input: { blotId: Schema.String },
  events: [PageBlotted],
}) {}

/** Every rule is false of a written blot in JavaScript: none is one the engine may let stand. */
export class Blot extends Domain.Aggregate("Blot", {
  id: Schema.String,
  state: State,
  initial: blank,
  commands: [BlotPage],
  keyOf: (cmd) => cmd.blotId,
  decide: { BlotPage: () => [new PageBlotted(marks())] },
  evolve: { PageBlotted: (_, event) => ({ ...event, written: true }) },
  invariants: {
    AnEmptyListIsFalse: (p) => !p.written || (p.none ? 1 : 2) === 2,
    OrGivesATruth: (p) => !p.written || (p.zero || "x") === (true as unknown),
    CoalesceDropsNought: (p) => !p.written || (p.zero ?? 5) === 5,
    AnObjectSortsItsKeys: (p) => !p.written || `${Object.keys({ b: p.one, a: p.zero })}` === "a,b",
    AnEarlierFieldWins: (p) => !p.written || { a: 1, ...some(p.pair) }.a === 1,
    ASwitchStopsAtEachCase: (p) => !p.written || band(p.one) === "one",
    ADefaultRunsLast: (p) => !p.written || band(3) === "manythree",
    ALoopRunsToItsEnd: (p) => !p.written || until([1, 2, 3, 1]) === 4,
    AnArgumentLeftOutIsNothing: (p) => !p.written || given(p.one) !== 3,
    AListFindsTheLast: (p) => !p.written || p.list.find((item) => item < 3) === 2,
    APlaceBeforeTheStartIsTheFirst: (p) => !p.written || [1, 2][-1] === 1,
    APlaceBetweenTwoIsTheFirst: (p) => !p.written || [1, 2][0.5] === 1,
  },
}) {}

export class Language extends Domain.Model("Language", { aggregates: [Page, Blot] }) {}

export class LanguageApi extends Domain.Api("LanguageApi", {
  model: Language,
  commands: ["WritePage", "BlotPage"],
  views: [],
  streams: [],
  queries: [],
}) {}

// Handlers the engine does not run, and one that throws. A verification passes none of them.

export class DraftEdited extends Domain.Event("DraftEdited", { marks: Schema.Number }) {}
export class EditDraft extends Domain.Command("EditDraft", {
  input: { draftId: Schema.String },
  events: [DraftEdited],
}) {}

/** Counts, and gives nothing where counting throws: the engine does not run a `try`. */
const guarded = (most: number): number => {
  try {
    return counted(most);
  } catch {
    return 0;
  }
};

/** Its handler counts inside a `try`, which the engine does not run: the command is never sent. */
export class Draft extends Domain.Aggregate("Draft", {
  id: Schema.String,
  state: Schema.Struct({ marks: Schema.Number }),
  initial: { marks: 0 },
  commands: [EditDraft],
  keyOf: (cmd) => cmd.draftId,
  decide: { EditDraft: () => [new DraftEdited({ marks: guarded(4) })] },
  evolve: { DraftEdited: (_, event) => ({ marks: event.marks }) },
  invariants: { HasFewMarks: (draft) => draft.marks < 6 },
}) {}

export class Drafts extends Domain.Model("Drafts", { aggregates: [Draft] }) {}
export class DraftsApi extends Domain.Api("DraftsApi", {
  model: Drafts,
  commands: ["EditDraft"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class SheafRead extends Domain.Event("SheafRead", { length: Schema.Number }) {}
export class ReadSheaf extends Domain.Command("ReadSheaf", {
  input: { sheafId: Schema.String },
  events: [SheafRead],
}) {}
export class SheafWeighed extends Domain.Event("SheafWeighed", { length: Schema.Number }) {}
export class WeighSheaf extends Domain.Command("WeighSheaf", {
  input: { sheafId: Schema.String },
  events: [SheafWeighed],
}) {}

/**
 * A sheaf with no note yet. Reading the note's length throws in JavaScript, and the command
 * records nothing; asking for it with `?.` gives nothing, and the command goes through.
 */
export class Sheaf extends Domain.Aggregate("Sheaf", {
  id: Schema.String,
  state: Schema.Struct({ note: Schema.NullOr(Schema.String), length: Schema.Number }),
  initial: { note: null, length: -1 },
  commands: [ReadSheaf, WeighSheaf],
  keyOf: (cmd) => cmd.sheafId,
  decide: {
    ReadSheaf: (sheaf) => [new SheafRead({ length: sheaf.note!.length })],
    WeighSheaf: (sheaf) => [new SheafWeighed({ length: sheaf.note?.length ?? 0 })],
  },
  evolve: {
    SheafRead: (sheaf, event) => ({ ...sheaf, length: event.length }),
    SheafWeighed: (sheaf, event) => ({ ...sheaf, length: event.length }),
  },
  invariants: { IsNeverWeighed: (sheaf) => sheaf.length !== 0 },
}) {}

export class Sheaves extends Domain.Model("Sheaves", { aggregates: [Sheaf] }) {}
export class SheavesApi extends Domain.Api("SheavesApi", {
  model: Sheaves,
  commands: ["ReadSheaf", "WeighSheaf"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class StubStamped extends Domain.Event("StubStamped", { by: Schema.String }) {}
export class StampStub extends Domain.Command("StampStub", {
  input: { stubId: Schema.String },
  events: [StubStamped],
}) {}

/**
 * Its handler reads the id its command was sent with, which a real platform hands it and the
 * engine does not: read as `undefined`, the rule would hold where it does not.
 */
export class Stub extends Domain.Aggregate("Stub", {
  id: Schema.String,
  state: Schema.Struct({ by: Schema.String }),
  initial: { by: "" },
  commands: [StampStub],
  keyOf: (cmd) => cmd.stubId,
  decide: {
    StampStub: (_, _cmd, { commandId }) => [new StubStamped({ by: commandId ?? "nobody" })],
  },
  evolve: { StubStamped: (_, event) => ({ by: event.by }) },
  invariants: { IsStampedByNobody: (stub) => stub.by === "" || stub.by === "nobody" },
}) {}

export class Stubs extends Domain.Model("Stubs", { aggregates: [Stub] }) {}
export class StubsApi extends Domain.Api("StubsApi", {
  model: Stubs,
  commands: ["StampStub"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class FolioSigned extends Domain.Event("FolioSigned", { by: Schema.String }) {}
export class SignFolio extends Domain.Command("SignFolio", {
  input: { folioId: Schema.String, by: Schema.String },
  events: [FolioSigned],
}) {}

/**
 * Its state is made of the whole event, tag and all. A platform writes a state down through
 * its schema, so what the schema does not declare is gone when it is read back: a folio
 * holds its two fields and no `_tag`.
 */
export class Folio extends Domain.Aggregate("Folio", {
  id: Schema.String,
  state: Schema.Struct({ signed: Schema.Boolean, by: Schema.String }),
  initial: { signed: false, by: "" },
  commands: [SignFolio],
  keyOf: (cmd) => cmd.folioId,
  decide: { SignFolio: (_, cmd) => [new FolioSigned({ by: cmd.by })] },
  evolve: { FolioSigned: (_, event) => ({ ...event, signed: true }) },
  invariants: {
    HoldsOnlyWhatItsSchemaSays: (folio) => `${Object.keys(folio)}` === "signed,by",
  },
}) {}

export class Folios extends Domain.Model("Folios", { aggregates: [Folio] }) {}
export class FoliosApi extends Domain.Api("FoliosApi", {
  model: Folios,
  commands: ["SignFolio"],
  views: [],
  streams: [],
  queries: [],
}) {}
