import * as Domain from "@alchemy.run/domain";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export class Turned extends Domain.Event("Turned", { by: Schema.Int }) {}
export class Turn extends Domain.Command("Turn", {
  input: { id: Schema.String, by: Schema.Int },
  events: [Turned],
  rejects: [],
}) {}

/** A knob held between nought and ten by the library, and the last turn it was given. */
export class Volume extends Domain.Aggregate("Volume", {
  id: Schema.String,
  state: Schema.Struct({ at: Schema.Int, last: Schema.Option(Schema.Int) }),
  initial: { at: 0, last: Option.none() },
  commands: [Turn],
  keyOf: (cmd) => cmd.id,
  decide: { Turn: (_volume, cmd) => [new Turned({ by: cmd.by })] },
  evolve: {
    Turned: (volume, event) => ({
      at: Number.clamp(volume.at + event.by, { minimum: 0, maximum: 10 }),
      last: Option.map(Option.some(event.by), (by) => by),
    }),
  },
  invariants: {
    InRange: (volume) => volume.at >= 0 && volume.at <= 10,
    TurnedOrAtStart: (volume) => Option.isSome(volume.last) || volume.at === 0,
    BigTurnsKeepItInRange: (volume) =>
      Option.getOrElse(
        Option.filter(volume.last, (by) => by > 3),
        () => 0,
      ) <= 0 || volume.at >= 0,
    AtMostFive: (volume) => volume.at <= 5,
    NeverTurned: (volume) => Option.isNone(volume.last),
    // A turn read back as a result: a success where it turned, a failure where it did not.
    ReadBackInRange: (volume) =>
      Result.match(
        Result.fromNullishOr(Option.getOrUndefined(volume.last), () => "never"),
        {
          onFailure: () => volume.at === 0,
          onSuccess: () =>
            Result.isSuccess(Result.map(Result.succeed(volume.at), (at) => at <= 10)),
        },
      ),
    ReadBackFails: (volume) =>
      Result.isFailure(Result.fromNullishOr(Option.getOrUndefined(volume.last), () => "never")),
    // A tag asked of the option, with the value first and with the tag alone.
    TaggedTurn: (volume) =>
      Predicate.isTagged(volume.last, "Some") || Predicate.isTagged("None")(volume.last),
    TaggedTurnOnce: (volume) => Predicate.isTagged(volume.last, "None"),
    // `Number.between` has no contract: a proof does not follow it.
    BetweenBounds: (volume) => Number.between(volume.at, { minimum: 0, maximum: 10 }),
  },
}) {}

export class Volumes extends Domain.Model("Volumes", { aggregates: [Volume] }) {}
export class VolumesApi extends Domain.Api("VolumesApi", { model: Volumes, commands: ["Turn"] }) {}
