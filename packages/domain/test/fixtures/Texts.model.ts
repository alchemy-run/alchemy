import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// Texts, as a proof reads them. Every rule of `Tag` holds and is proved, whatever it is named,
// and every rule of `Slip` is close to one that holds and does not.

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(12));
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 99 }));

export class Named extends Domain.Event("Named", {
  name: Schema.String,
  note: Schema.String,
  count: Schema.Int,
  weight: Schema.Finite,
}) {}
export class Rename extends Domain.Command("Rename", {
  input: {
    tagId: Schema.String,
    name: Name,
    note: Schema.String,
    count: Count,
    weight: Schema.Finite,
  },
  events: [Named],
}) {}

const State = Schema.Struct({
  name: Name,
  note: Schema.String,
  count: Schema.Int,
  label: Schema.String,
  added: Schema.String,
  joined: Schema.String,
  code: Schema.String,
  first: Schema.String,
  rest: Schema.String,
  letter: Schema.NullOr(Schema.String),
  slug: Schema.String,
  weight: Schema.Finite,
  scale: Schema.String,
});

const initial = {
  name: "x",
  note: "",
  count: 0,
  label: "tag-x",
  added: "x:0",
  joined: "x,0",
  code: "0",
  first: "x",
  rest: "",
  letter: null,
  slug: "",
  weight: 0,
  scale: "0kg",
};

const evolve = {
  Named: (
    _: unknown,
    { name, note, count, weight }: { name: string; note: string; count: number; weight: number },
  ) => ({
    name,
    note,
    count,
    label: `tag-${name}`,
    added: name + ":" + count,
    joined: [name, count].join(","),
    code: String(count),
    first: name.slice(0, 1),
    rest: name.slice(1),
    letter: name[1] ?? null,
    slug: note.trim().toLowerCase(),
    weight,
    scale: `${weight}kg`,
  }),
};

export class Tag extends Domain.Aggregate("Tag", {
  id: Schema.String,
  state: State,
  initial,
  commands: [Rename],
  keyOf: (cmd) => cmd.tagId,
  decide: {
    Rename: (_tag, { name, note, count, weight }) => [new Named({ name, note, count, weight })],
  },
  evolve,
  invariants: {
    IsNamed: (tag) => tag.name !== "",
    NameIsShort: (tag) => tag.name.length <= 12,
    LabelIsShort: (tag) => tag.label.length > 4 && tag.label.length <= 16,
    LabelIsOfTheName: (tag) => tag.label === "tag-" + tag.name,
    LabelStartsAsOne: (tag) => tag.label.startsWith("tag-") && tag.label.indexOf("tag-") === 0,
    LabelEndsInTheName: (tag) => tag.label.endsWith(tag.name),
    LabelHoldsTheName: (tag) => tag.label.includes(tag.name),
    LabelCutIsTheName: (tag) => tag.label.slice(4) === tag.name,
    AddedIsWritten: (tag) => tag.added === `${tag.name}:${tag.count}`,
    JoinedIsAsLong: (tag) => tag.joined.length === tag.added.length,
    // A count from nought to ninety-nine is one digit or two.
    CodeIsShort: (tag) => tag.code.length >= 1 && tag.code.length <= 2,
    FirstAndRestAreTheName: (tag) => tag.first + tag.rest === tag.name,
    FirstIsOne: (tag) => tag.first.length === 1,
    FirstIsWhatIsThere: (tag) => tag.first === tag.name[0] && tag.first === tag.name.charAt(0),
    TheLastIsCutFromTheEnd: (tag) => tag.name.slice(-1) === tag.name[tag.name.length - 1],
    NoLetterWhereThereIsNone: (tag) => (tag.letter === null) === (tag.name.length === 1),
    // What it is written as is not known, and is the same each time it is written.
    SlugIsOfTheNote: (tag) => tag.slug === tag.note.trim().toLowerCase(),
    ScaleSaysTheWeight: (tag) => tag.scale === tag.weight + "kg" && tag.scale.endsWith("kg"),
    OneComesFirst: (tag) => tag.name < tag.note || tag.note <= tag.name,
    NothingComesBeforeNothing: (tag) => !(tag.name < ""),
    // Letters as JavaScript counts them: this one is two halves.
    AFaceIsTwo: (tag) => tag.note !== "😀" || tag.note.length === 2,
    AFaceComesFirst: (tag) => tag.note !== "😀" || tag.note < "￿",
    // A text a solver would take for the letter it is the number of.
    AWrittenNumberIsNoLetter: (tag) => tag.note !== "\\u{41}" || tag.note.length === 6,
  },
}) {}

export class Named2 extends Domain.Event("SlipNamed", {
  name: Schema.String,
  note: Schema.String,
  count: Schema.Int,
  weight: Schema.Finite,
}) {}
export class RenameSlip extends Domain.Command("RenameSlip", {
  input: {
    slipId: Schema.String,
    name: Name,
    note: Schema.String,
    count: Count,
    weight: Schema.Finite,
  },
  events: [Named2],
}) {}

export class Slip extends Domain.Aggregate("Slip", {
  id: Schema.String,
  state: State,
  initial,
  commands: [RenameSlip],
  keyOf: (cmd) => cmd.slipId,
  decide: {
    RenameSlip: (_slip, { name, note, count, weight }) => [
      new Named2({ name, note, count, weight }),
    ],
  },
  evolve: { SlipNamed: evolve.Named },
  invariants: {
    HasANote: (slip) => slip.count === 0 || slip.note !== "",
    LabelIsNotOfTwo: (slip) => slip.label.length !== 6,
    LabelIsShorter: (slip) => slip.label.length <= 15,
    CodeIsOneDigit: (slip) => slip.code.length === 1,
    NameIsNotTheNote: (slip) => !slip.note.startsWith(slip.name),
    AFaceIsOne: (slip) => slip.note !== "😀" || slip.note.length === 1,
    AFaceComesLast: (slip) => slip.note !== "😀" || slip.note > "￿",
    AWrittenNumberIsALetter: (slip) => slip.note !== "\\u{41}" || slip.note.length === 1,
    SlugIsTheNote: (slip) => slip.slug === slip.note,
    ScaleIsShort: (slip) => slip.scale.length <= 4,
    TheNoteComesFirst: (slip) => slip.note <= slip.name,
  },
}) {}

export class Marked extends Domain.Event("Marked", { mark: Schema.String }) {}
export class PutMark extends Domain.Command("PutMark", {
  input: { markId: Schema.String, mark: Schema.String },
  events: [Marked],
}) {}

/** A mark that is written as the number of a letter, which is not that letter. */
export class Mark extends Domain.Aggregate("Mark", {
  id: Schema.String,
  state: Schema.Struct({ isNumber: Schema.Boolean, isLetter: Schema.Boolean }),
  initial: { isNumber: false, isLetter: false },
  commands: [PutMark],
  keyOf: (cmd) => cmd.markId,
  decide: { PutMark: (_mark, { mark }) => [new Marked({ mark })] },
  evolve: {
    Marked: (_mark, { mark }) => ({ isNumber: mark === "\\u{41}", isLetter: mark === "A" }),
  },
  invariants: {
    IsNotBoth: (mark) => !(mark.isNumber && mark.isLetter),
    ANumberIsItsLetter: (mark) => !mark.isNumber || mark.isLetter,
  },
}) {}

export class Texts extends Domain.Model("Texts", { aggregates: [Tag, Slip, Mark] }) {}
export class TextsApi extends Domain.Api("TextsApi", {
  model: Texts,
  commands: ["Rename", "RenameSlip", "PutMark"],
}) {}
