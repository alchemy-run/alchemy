import * as Aggregate from "@alchemy.run/domain/Aggregate";
import * as Command from "@alchemy.run/domain/Command";
import * as Event from "@alchemy.run/domain/Event";
import * as S from "effect/Schema";

export class Moved extends Event.make("Moved", {
  delta: S.Int,
  tag: S.Int,
}) {}

export class Move extends Command.make("Move", {
  input: { id: S.String, mode: S.Int, amount: S.Int },
  events: [Moved],
  rejects: [],
}) {}

export class SplitRules extends Aggregate.make("SplitRules", {
  id: S.String,
  state: S.Struct({ a: S.Int, b: S.Int, floor: S.Int }),
  initial: { a: 0, b: 0, floor: 0 },
  invariants: {
    ANonNegative: (s) => s.a >= 0,
    BNonNegative: (s) => s.b >= 0,
    FloorKept: (s) => s.floor >= 0,
  },
  commands: [Move],
  events: [Moved],
  keyOf: (cmd) => cmd.id,
  decide: {
    Move: (_state, cmd) => {
      if (cmd.mode === 0) return [Moved.make({ delta: -1, tag: 0 })];
      if (cmd.mode === 1) return [Moved.make({ delta: -1, tag: 1 })];
      return [Moved.make({ delta: 1, tag: 2 })];
    },
  },
  evolve: {
    Moved: (s, e) => {
      if (e.tag === 0) return { ...s, a: s.a + e.delta };
      if (e.tag === 1) return { ...s, b: s.b + e.delta };
      return { ...s, a: s.a + 1, b: s.b + 1, floor: s.floor + 1 };
    },
  },
}) {}
