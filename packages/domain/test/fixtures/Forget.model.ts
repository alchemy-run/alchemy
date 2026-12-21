import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class Asked extends Domain.Event("Asked", {}) {}
export class Forgotten extends Domain.Event("Forgotten", {}) {}

/** What both commands are given, written once and named: a command's fields need not be written in it. */
const patron = { id: Schema.String };

export class AskToForget extends Domain.Command("AskToForget", {
  input: patron,
  events: [Asked],
  rejects: [],
}) {}

/** Sent only by the policy, once the patron's key is gone. */
export class MarkForgotten extends Domain.Command("MarkForgotten", {
  input: patron,
  events: [Forgotten],
}) {}

export class Patron extends Domain.Aggregate("Patron", {
  id: Schema.String,
  state: Schema.Struct({ asked: Schema.Boolean, forgotten: Schema.Boolean }),
  initial: { asked: false, forgotten: false },
  invariants: {
    ForgottenOnlyWhenAsked: (patron) => !patron.forgotten || patron.asked,
  },
  commands: [AskToForget, MarkForgotten],
  keyOf: (cmd) => cmd.id,
  decide: {
    AskToForget: () => [new Asked({})],
    MarkForgotten: (patron) => (patron.forgotten ? [] : [new Forgotten({})]),
  },
  evolve: {
    Asked: (patron) => ({ ...patron, asked: true }),
    Forgotten: (patron) => ({ ...patron, forgotten: true }),
  },
}) {}

/** Whenever a patron asks, shred their key, and then say they are forgotten. */
export class Forget extends Domain.Policy("Forget", { from: Patron, on: [Asked] }) {}

export const ForgetLive = Forget.toLayer(
  Effect.gen(function* () {
    const vault = yield* Domain.Vault;
    const patrons = yield* Patron;
    return Effect.fn(function* ({ source }) {
      yield* vault.shred(source.id).pipe(Effect.orDie);
      yield* patrons.send(new MarkForgotten({ id: source.id }));
    });
  }),
);

/** A patron who asked is forgotten once what reacts has run: looked for, and found. */
export class Patrons extends Domain.Model("Patrons", {
  aggregates: [Patron],
  policies: [Forget],
  invariants: {
    WhoAskedIsForgotten: (patrons) =>
      patrons.Patron.every((patron) => !patron.state.asked || patron.state.forgotten),
  },
  sometimes: {
    SomeoneIsForgotten: (patrons) => patrons.Patron.some((patron) => patron.state.forgotten),
  },
}) {}

export class PatronsApi extends Domain.Api("PatronsApi", {
  model: Patrons,
  commands: ["AskToForget"],
  views: [],
  streams: [],
  queries: [],
}) {}
