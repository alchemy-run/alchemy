import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Wound extends Domain.Event("Wound", { by: Schema.Int }) {}

export class Wind extends Domain.Command("Wind", {
  input: { id: Schema.String, by: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 })) },
  events: [Wound],
}) {}

/** A spring: it starts slack, and every time it is wound it is wound further. */
export class Spring extends Domain.Aggregate("Spring", {
  id: Schema.String,
  state: Schema.Struct({ turns: Schema.Int }),
  initial: { turns: 0 },
  // Not so of a spring nothing has wound: it is said of one that has recorded.
  invariants: { IsWound: (spring) => spring.turns > 0 },
  commands: [Wind],
  keyOf: (cmd) => cmd.id,
  decide: { Wind: (_, command) => [new Wound({ by: command.by })] },
  evolve: { Wound: (spring, event) => ({ turns: spring.turns + event.by }) },
}) {}

export class Coiled extends Domain.Event("Coiled", { by: Schema.Int }) {}

/** A coil: wound only beside a spring, by a decision. */
export class Coil extends Domain.Aggregate("Coil", {
  id: Schema.String,
  state: Schema.Struct({ turns: Schema.Int }),
  initial: { turns: 0 },
  commands: [],
  events: [Coiled],
  decide: {},
  evolve: { Coiled: (coil, event) => ({ turns: coil.turns + event.by }) },
  // Said of a coil that records: one a decision only reads is not wound further.
  transitions: { WoundFurther: ({ before, after }) => after.turns > before.turns },
}) {}

export class WindBoth extends Domain.Command("WindBoth", {
  input: {
    spring: Schema.String,
    coil: Schema.String,
    by: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  },
  events: [Wound, Coiled],
}) {}

/** Winds a spring and a coil at once, or neither: asked to wind by nothing, it records nothing. */
export class Pair extends Domain.Decision(WindBoth, {
  reads: { spring: Spring, coil: Coil },
  keyOf: (cmd) => ({ spring: cmd.spring, coil: cmd.coil }),
  decide: ({ spring, coil }, cmd) =>
    cmd.by === 0
      ? []
      : [spring.record(new Wound({ by: cmd.by })), coil.record(new Coiled({ by: cmd.by }))],
  transitions: {
    // Said of what it records: of a step that records nothing there is nothing to say.
    BothAreWoundFurther: ({ before, after }) =>
      after.spring.turns > before.spring.turns && after.coil.turns > before.coil.turns,
  },
}) {}

export class WindAfter extends Domain.Command("WindAfter", {
  input: { spring: Schema.String, coil: Schema.String },
  events: [Wound],
}) {}

/** Winds a spring as far as a coil already is: it reads both and records on one. */
export class Follow extends Domain.Decision(WindAfter, {
  reads: { spring: Spring, coil: Coil },
  keyOf: (cmd) => ({ spring: cmd.spring, coil: cmd.coil }),
  decide: ({ spring, coil }) =>
    coil.state.turns > 0 && coil.state.turns <= 2
      ? [spring.record(new Wound({ by: coil.state.turns }))]
      : [],
}) {}

/** Springs wound one at a time and two at a time, where winding two can do nothing. */
export class Springs extends Domain.Model("Springs", {
  aggregates: [Spring, Coil],
  decisions: [Pair, Follow],
}) {}

export class SpringsApi extends Domain.Api("SpringsApi", {
  model: Springs,
  commands: ["Wind", "WindBoth", "WindAfter"],
  views: [],
  streams: [],
  queries: [],
}) {}
