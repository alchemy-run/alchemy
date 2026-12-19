import * as Domain from "@alchemy.run/domain";
import * as S from "effect/Schema";

// Checks past a text's or a number's: a filter of the model's own on a record, a list's
// length, a prefix the solver says, and a filter on a text that is known. `Range` and
// `List` come to states their schemas refuse; `Prefix` and `Labelling` never do. `Drop`
// records an event its schema refuses, which a platform throws on.

const Ordered = S.Struct({ n: S.Natural, lo: S.Int, hi: S.Int }).check(
  S.makeFilter((range) => range.lo <= range.hi),
);

export class Ranged extends Domain.Event("Ranged", { n: S.Natural, lo: S.Int, hi: S.Int }) {}

export class Range extends Domain.Aggregate("Range", {
  id: S.String,
  state: Ordered,
  initial: { n: 0, lo: 0, hi: 0 },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Ranged],
  evolve: { Ranged: (_s, e) => ({ n: e.n, lo: e.lo, hi: e.hi }) },
}) {}

export class SetRange extends Domain.Command("SetRange", {
  input: { n: S.Natural, lo: S.Int, hi: S.Int },
  events: [Ranged],
  rejects: [],
}) {}

export class Ranging extends Domain.Decision(SetRange, {
  reads: { range: Range },
  keyOf: () => ({ range: "range" }),
  decide: ({ range }, cmd) => [range.record(Ranged.make({ n: cmd.n, lo: cmd.lo, hi: cmd.hi }))],
}) {}

export class Listed extends Domain.Event("Listed", { n: S.Natural, item: S.String }) {}

export class List extends Domain.Aggregate("List", {
  id: S.String,
  state: S.Struct({ n: S.Natural, items: S.Array(S.String).check(S.isMaxLength(1)) }),
  initial: { n: 0, items: [] },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Listed],
  // Two at most, so a search ends: the second is already one too many.
  evolve: {
    Listed: (s, e) => ({ n: e.n, items: s.items.length < 2 ? [...s.items, e.item] : s.items }),
  },
}) {}

export class AddItem extends Domain.Command("AddItem", {
  input: { n: S.Natural, item: S.String },
  events: [Listed],
  rejects: [],
}) {}

export class Listing extends Domain.Decision(AddItem, {
  reads: { list: List },
  keyOf: () => ({ list: "list" }),
  decide: ({ list }, cmd) => [list.record(Listed.make({ n: cmd.n, item: cmd.item }))],
}) {}

export class Prefixed extends Domain.Event("Prefixed", { n: S.Natural, name: S.String }) {}

export class Prefix extends Domain.Aggregate("Prefix", {
  id: S.String,
  state: S.Struct({ n: S.Natural, name: S.String.check(S.isStartingWith("a-")) }),
  initial: { n: 0, name: "a-" },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Prefixed],
  evolve: { Prefixed: (_s, e) => ({ n: e.n, name: "a-" + e.name }) },
}) {}

export class Rename extends Domain.Command("Rename", {
  input: { n: S.Natural, name: S.String },
  events: [Prefixed],
  rejects: [],
}) {}

export class Renaming extends Domain.Decision(Rename, {
  reads: { prefix: Prefix },
  keyOf: () => ({ prefix: "prefix" }),
  decide: ({ prefix }, cmd) => [prefix.record(Prefixed.make({ n: cmd.n, name: cmd.name }))],
}) {}

const Label = S.String.check(S.makeFilter((label) => label.trim() === label && label.length > 0));

export class Labelled extends Domain.Event("Labelled", { n: S.Natural }) {}

export class Labelling extends Domain.Aggregate("Labelling", {
  id: S.String,
  state: S.Struct({ n: S.Natural, label: Label }),
  initial: { n: 0, label: "new" },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Labelled],
  evolve: { Labelled: (_s, e) => ({ n: e.n, label: "seen" }) },
}) {}

export class Label_ extends Domain.Command("Label", {
  input: { n: S.Natural },
  events: [Labelled],
  rejects: [],
}) {}

export class Labelling_ extends Domain.Decision(Label_, {
  reads: { labelling: Labelling },
  keyOf: () => ({ labelling: "labelling" }),
  decide: ({ labelling }, cmd) => [labelling.record(Labelled.make({ n: cmd.n }))],
}) {}

export class Dropped extends Domain.Event("Dropped", { n: S.Natural }) {}

export class Drop extends Domain.Aggregate("Drop", {
  id: S.String,
  state: S.Struct({ n: S.Natural }),
  initial: { n: 0 },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Dropped],
  evolve: { Dropped: (_s, e) => ({ n: e.n }) },
}) {}

export class DropOne extends Domain.Command("DropOne", {
  input: { n: S.Natural },
  events: [Dropped],
  rejects: [],
}) {}

export class Dropping extends Domain.Decision(DropOne, {
  reads: { drop: Drop },
  keyOf: () => ({ drop: "drop" }),
  decide: ({ drop }, cmd) => [drop.record(Dropped.make({ n: cmd.n - 1 }))],
}) {}

export class Filtered extends Domain.Model("Filtered", {
  aggregates: [Range, List, Prefix, Labelling, Drop],
  decisions: [Ranging, Listing, Renaming, Labelling_, Dropping],
}) {}

export class FilteredApi extends Domain.Api("FilteredApi", {
  model: Filtered,
  commands: ["SetRange", "AddItem", "Rename", "Label", "DropOne"],
  views: [],
  streams: [],
  queries: [],
}) {}
