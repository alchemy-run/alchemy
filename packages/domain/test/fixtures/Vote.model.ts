import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class VoteCast extends Domain.Event("VoteCast", { weight: Schema.Int }) {}

export class VoteWithdrawn extends Domain.Event("VoteWithdrawn", {}) {}

export class AlreadyCast extends Domain.Rejection("AlreadyCast", {}) {}

export class Cast extends Domain.Command("Cast", {
  input: { id: Schema.String, weight: Schema.Int.check(Schema.isGreaterThan(0)) },
  events: [VoteCast],
  rejects: [AlreadyCast],
}) {}

export class Withdraw extends Domain.Command("Withdraw", {
  input: { id: Schema.String },
  events: [VoteWithdrawn],
}) {}

/** A ballot: cast once, with a weight, and withdrawn at most once after. */
export class Ballot extends Domain.Aggregate("Ballot", {
  id: Schema.String,
  state: Schema.Struct({ cast: Schema.Boolean, weight: Schema.Int }),
  initial: { cast: false, weight: 0 },
  commands: [Cast, Withdraw],
  keyOf: (cmd) => cmd.id,
  invariants: {
    AnUncastBallotWeighsNothing: (ballot) => ballot.cast || ballot.weight === 0,
  },
  decide: {
    Cast: (ballot, command) =>
      ballot.cast ? new AlreadyCast() : [new VoteCast({ weight: command.weight })],
    Withdraw: (ballot) => (ballot.cast ? [new VoteWithdrawn({})] : []),
  },
  evolve: {
    VoteCast: (_, event) => ({ cast: true, weight: event.weight }),
    VoteWithdrawn: () => ({ cast: false, weight: 0 }),
  },
}) {}

const sum = (numbers: ReadonlyArray<number>) => numbers.reduce((total, one) => total + one, 0);

/**
 * An election. Its rules are about every ballot at once: counts and sums over
 * the ballots and over the events they recorded. A search of two ballots
 * keeps all of them; only some hold of every election.
 */
export class Election extends Domain.Model("Election", {
  aggregates: [Ballot],
  invariants: {
    /** As many ballots stand cast as were cast and not withdrawn since. */
    CastBallotsAreCounted: (election) =>
      election.Ballot.filter((ballot) => ballot.state.cast).length ===
      election.Ballot.flatMap((ballot) => ballot.events).filter(
        (event) => event._tag === "VoteCast",
      ).length -
        election.Ballot.flatMap((ballot) => ballot.events).filter(
          (event) => event._tag === "VoteWithdrawn",
        ).length,
    /**
     * By itself not kept from any ballot the schema allows: one may weigh less
     * than nothing, and withdrawing it adds weight. The rule below it says none
     * does, and with that one this is proved.
     */
    WeightIsWhatWasCast: (election) =>
      sum(election.Ballot.map((ballot) => ballot.state.weight)) <=
      sum(
        election.Ballot.flatMap((ballot) =>
          ballot.events.flatMap((event) => (event._tag === "VoteCast" ? [event.weight] : [])),
        ),
      ),
    /** True of the two ballots a search makes, and of no election with three. */
    AtMostTwoBallots: (election) => election.Ballot.length <= 2,
    /** Each ballot by itself: every command keeps it. */
    NoBallotWeighsLessThanNothing: (election) =>
      election.Ballot.every((ballot) => ballot.state.weight >= 0),
    /** True of two ballots and of no more: it copies the list, which a proof has no answer for. */
    ACopyHoldsAtMostTwo: (election) => [...election.Ballot].length <= 2,
    /** The same, counted one by one. */
    ALoopCountsAtMostTwo: (election) => {
      let count = 0;
      for (const _ballot of election.Ballot) count++;
      return count <= 2;
    },
    /** The same, by the functions of `Array`. */
    ArrayFromHoldsAtMostTwo: (election) => Array.from(election.Ballot).length <= 2,
    /** It reads a ballot by its place, which a proof has no answer for. */
    TheFirstBallotIsLight: (election) => (election.Ballot[0]?.state.weight ?? 0) >= 0,
  },
}) {}

export class ElectionApi extends Domain.Api("ElectionApi", {
  model: Election,
  commands: ["Cast", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}
