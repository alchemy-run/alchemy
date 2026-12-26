import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class JarFilled extends Domain.Event("JarFilled", { amount: Schema.Number }) {}
export class JarSealed extends Domain.Event("JarSealed", {}) {}

export class FillJar extends Domain.Command("FillJar", {
  input: { id: Schema.String, amount: Schema.Number },
  events: [JarFilled],
  rejects: [],
}) {}

export class SealJar extends Domain.Command("SealJar", {
  input: { id: Schema.String },
  events: [JarSealed],
  rejects: [],
}) {}

/** A jar that is filled, and then sealed. Filling does not look at whether it is sealed. */
export class Jar extends Domain.Aggregate("Jar", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Number, sealed: Schema.Boolean }),
  initial: { held: 0, sealed: false },
  invariants: {
    NeverBelowNothing: (jar) => jar.held >= 0,
    /** False: two fills of two hold four. */
    NeverOverThree: (jar) => jar.held <= 3,
  },
  transitions: {
    NeverLosesAny: ({ before, after }) => after.held >= before.held,
    /** False: a sealed jar is still filled. */
    ASealedJarKeepsWhatItHolds: ({ before, after }) => !before.sealed || after.held === before.held,
    /** False of the second seal: it is given the command, and sees a jar already sealed. */
    SealedOnce: ({ before, command }) => command._tag !== "SealJar" || !before.sealed,
  },
  commands: [FillJar, SealJar],
  keyOf: (cmd) => cmd.id,
  decide: {
    FillJar: (_jar, cmd) => [JarFilled.make({ amount: cmd.amount })],
    SealJar: () => [JarSealed.make({})],
  },
  evolve: {
    JarFilled: (jar, event) => ({ ...jar, held: jar.held + event.amount }),
    JarSealed: (jar) => ({ ...jar, sealed: true }),
  },
}) {}

export class Pantry extends Domain.Model("Pantry", { aggregates: [Jar] }) {}

export class PantryApi extends Domain.Api("PantryApi", {
  model: Pantry,
  commands: ["FillJar", "SealJar"],
  views: [],
  streams: [],
  queries: [],
}) {}
