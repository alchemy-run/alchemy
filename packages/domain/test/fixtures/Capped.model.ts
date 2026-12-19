import * as Domain from "@alchemy.run/domain";
import * as S from "effect/Schema";

// Each state is made with its schema's `make` from a field the command checked less than
// the state does: `make` throws on a command the API takes, so no step is shown to leave a
// state its schema allows. `Kept` is held to the same check as its command, and is.

const Code = S.String.check(S.isPattern(/^[a-z]+$/)).annotate({ examples: ["a", "b"] });

export class Shortened extends Domain.Event("Shortened", {
  n: S.Natural,
  name: S.String.check(S.isMaxLength(64)),
}) {}

export class Short extends Domain.Aggregate("Short", {
  id: S.String,
  state: S.Struct({ n: S.Natural, name: S.String.check(S.isMaxLength(3)) }),
  initial: { n: 0, name: "" },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Shortened],
  evolve: { Shortened: (_s, e) => ({ n: e.n, name: e.name }) },
}) {}

export class Shorten extends Domain.Command("Shorten", {
  input: { n: S.Natural, name: S.String.check(S.isMaxLength(64)) },
  events: [Shortened],
  rejects: [],
}) {}

export class Shortening extends Domain.Decision(Shorten, {
  reads: { short: Short },
  keyOf: () => ({ short: "short" }),
  decide: ({ short }, cmd) => [short.record(Shortened.make({ n: cmd.n, name: cmd.name }))],
}) {}

export class Coded extends Domain.Event("Coded", { n: S.Natural, code: S.String }) {}

export class Coding extends Domain.Aggregate("Coding", {
  id: S.String,
  state: S.Struct({ n: S.Natural, code: Code }),
  initial: { n: 0, code: "a" },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Coded],
  evolve: { Coded: (_s, e) => ({ n: e.n, code: e.code }) },
}) {}

export class Code_ extends Domain.Command("Code", {
  input: { n: S.Natural, code: S.String },
  events: [Coded],
  rejects: [],
}) {}

export class Encoding extends Domain.Decision(Code_, {
  reads: { coding: Coding },
  keyOf: () => ({ coding: "coding" }),
  decide: ({ coding }, cmd) => [coding.record(Coded.make({ n: cmd.n, code: cmd.code }))],
}) {}

export class Halved extends Domain.Event("Halved", { n: S.Natural, even: S.Int }) {}

export class Even extends Domain.Aggregate("Even", {
  id: S.String,
  state: S.Struct({ n: S.Natural, even: S.Int.check(S.isMultipleOf(2)) }),
  initial: { n: 0, even: 0 },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Halved],
  evolve: { Halved: (_s, e) => ({ n: e.n, even: e.even }) },
}) {}

export class Halve extends Domain.Command("Halve", {
  input: { n: S.Natural, even: S.Int },
  events: [Halved],
  rejects: [],
}) {}

export class Halving extends Domain.Decision(Halve, {
  reads: { even: Even },
  keyOf: () => ({ even: "even" }),
  decide: ({ even }, cmd) => [even.record(Halved.make({ n: cmd.n, even: cmd.even }))],
}) {}

export class Kept extends Domain.Event("Kept", { n: S.Natural, code: Code }) {}

export class Keep extends Domain.Aggregate("Keep", {
  id: S.String,
  state: S.Struct({ n: S.Natural, code: Code }),
  initial: { n: 0, code: "a" },
  invariants: { NeverNegative: (s) => s.n >= 0 },
  events: [Kept],
  evolve: { Kept: (s, e) => ({ n: e.n, code: e.n > 0 ? e.code : s.code }) },
}) {}

export class KeepCode extends Domain.Command("KeepCode", {
  input: { n: S.Natural, code: Code },
  events: [Kept],
  rejects: [],
}) {}

export class Keeping extends Domain.Decision(KeepCode, {
  reads: { keep: Keep },
  keyOf: () => ({ keep: "keep" }),
  decide: ({ keep }, cmd) => [keep.record(Kept.make({ n: cmd.n, code: cmd.code }))],
}) {}

export class Capped extends Domain.Model("Capped", {
  aggregates: [Short, Coding, Even, Keep],
  decisions: [Shortening, Encoding, Halving, Keeping],
}) {}

export class CappedApi extends Domain.Api("CappedApi", {
  model: Capped,
  commands: ["Shorten", "Code", "Halve", "KeepCode"],
  views: [],
  streams: [],
  queries: [],
}) {}
