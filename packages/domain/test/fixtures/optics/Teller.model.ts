import * as Domain from "@alchemy.run/domain";
import * as Optic from "effect/Optic";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export const TellerState = Schema.TaggedUnion({
  Closed: {},
  Open: { queue: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), served: Schema.Int },
  Paused: { queue: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), served: Schema.Int },
});
export type TellerState = typeof TellerState.Type;

const queue = Optic.id<TellerState>().tag("Open").key("queue");

export class TellerOpened extends Domain.Event("TellerOpened", {}) {}

export class Joined extends Domain.Event("Joined", {}) {}

export class Served extends Domain.Event("Served", {}) {}

export class Paused extends Domain.Event("Paused", {}) {}

export class Closed extends Domain.Event("Closed", {}) {}

export class NotOpen extends Domain.Rejection("NotOpen", {}) {}

export class NobodyWaiting extends Domain.Rejection("NobodyWaiting", {}) {}

export class OpenTeller extends Domain.Command("OpenTeller", {
  input: { id: Schema.String },
  events: [TellerOpened],
  rejects: [NotOpen],
}) {}

export class Join extends Domain.Command("Join", {
  input: { id: Schema.String },
  events: [Joined],
  rejects: [NotOpen],
}) {}

export class Serve extends Domain.Command("Serve", {
  input: { id: Schema.String },
  events: [Served],
  rejects: [NotOpen, NobodyWaiting],
}) {}

export class Pause extends Domain.Command("Pause", {
  input: { id: Schema.String },
  events: [Paused],
  rejects: [NotOpen],
}) {}

export class Close extends Domain.Command("Close", {
  input: { id: Schema.String },
  events: [Closed],
}) {}

export class Rush extends Domain.Command("Rush", {
  input: { id: Schema.String },
  events: [Served],
  rejects: [NotOpen],
}) {}

/** A queue at a teller, which may pause. Rush serves without asking who waits. */
export class Teller extends Domain.Aggregate("Teller", {
  id: Schema.String,
  state: TellerState,
  initial: { _tag: "Closed" },
  invariants: {
    NeverNegative: (teller) =>
      TellerState.matchOrElse(
        teller,
        { Open: (open) => open.queue >= 0 && open.served >= 0 },
        (other) => !Predicate.isTagged(other, "Paused") || other.queue >= 0,
      ),
  },
  transitions: {
    ServingNeverStops: ({ before, after }) =>
      !TellerState.isAnyOf(["Open", "Paused"])(before) ||
      !TellerState.isAnyOf(["Open", "Paused"])(after) ||
      after.served >= before.served,
  },
  commands: [OpenTeller, Join, Serve, Pause, Close, Rush],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenTeller: (state) =>
      TellerState.guards.Closed(state) ? [new TellerOpened({})] : new NotOpen({}),
    Join: (state) => (Predicate.isTagged(state, "Open") ? [new Joined({})] : new NotOpen({})),
    Serve: (state) =>
      TellerState.match(state, {
        Closed: () => new NotOpen({}),
        Paused: () => new NotOpen({}),
        Open: (open) => (open.queue > 0 ? [new Served({})] : new NobodyWaiting({})),
      }),
    Pause: (state) => (TellerState.guards.Open(state) ? [new Paused({})] : new NotOpen({})),
    Close: () => [new Closed({})],
    Rush: (state) => (Predicate.isTagged("Open")(state) ? [new Served({})] : new NotOpen({})),
  },
  evolve: {
    TellerOpened: () => TellerState.cases.Open.make({ queue: 0, served: 0 }),
    Joined: (state) => queue.modify((waiting) => waiting + 1)(state),
    Served: (state) =>
      TellerState.match(state, {
        Closed: (closed) => closed,
        Paused: (paused) => paused,
        Open: (open) => ({ ...open, queue: open.queue - 1, served: open.served + 1 }),
      }),
    Paused: (state) =>
      TellerState.matchOrElse(
        state,
        {
          Open: (open) => TellerState.cases.Paused.make({ queue: open.queue, served: open.served }),
        },
        (other) => other,
      ),
    Closed: () => TellerState.cases.Closed.make({}),
  },
}) {}

/** The same teller, served only when somebody waits: every rule holds of every state. */
export class TidyTeller extends Domain.Aggregate("TidyTeller", {
  id: Schema.String,
  state: TellerState,
  initial: { _tag: "Closed" },
  invariants: {
    NeverNegative: (teller) =>
      TellerState.matchOrElse(
        teller,
        { Open: (open) => open.queue >= 0 && open.served >= 0 },
        (other) => !Predicate.isTagged(other, "Paused") || other.queue >= 0,
      ),
  },
  transitions: {
    ServingNeverStops: ({ before, after }) =>
      !TellerState.isAnyOf(["Open", "Paused"])(before) ||
      !TellerState.isAnyOf(["Open", "Paused"])(after) ||
      after.served >= before.served,
  },
  commands: [OpenTeller, Join, Serve, Pause, Close],
  keyOf: (cmd) => cmd.id,
  decide: {
    OpenTeller: (state) =>
      TellerState.guards.Closed(state) ? [new TellerOpened({})] : new NotOpen({}),
    Join: (state) => (Predicate.isTagged(state, "Open") ? [new Joined({})] : new NotOpen({})),
    Serve: (state) =>
      TellerState.match(state, {
        Closed: () => new NotOpen({}),
        Paused: () => new NotOpen({}),
        Open: (open) => (open.queue > 0 ? [new Served({})] : new NobodyWaiting({})),
      }),
    Pause: (state) => (TellerState.guards.Open(state) ? [new Paused({})] : new NotOpen({})),
    Close: () => [new Closed({})],
  },
  evolve: {
    TellerOpened: () => TellerState.cases.Open.make({ queue: 0, served: 0 }),
    Joined: (state) => queue.modify((waiting) => waiting + 1)(state),
    Served: (state) =>
      TellerState.match(state, {
        Closed: (closed) => closed,
        Paused: (paused) => paused,
        Open: (open) => ({ ...open, queue: open.queue - 1, served: open.served + 1 }),
      }),
    Paused: (state) =>
      TellerState.matchOrElse(
        state,
        {
          Open: (open) => TellerState.cases.Paused.make({ queue: open.queue, served: open.served }),
        },
        (other) => other,
      ),
    Closed: () => TellerState.cases.Closed.make({}),
  },
}) {}

export class Tellers extends Domain.Model("Tellers", { aggregates: [Teller] }) {}

export class TellersApi extends Domain.Api("TellersApi", {
  model: Tellers,
  commands: ["OpenTeller", "Join", "Serve", "Pause", "Close", "Rush"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class TidyTellers extends Domain.Model("TidyTellers", { aggregates: [TidyTeller] }) {}

export class TidyTellersApi extends Domain.Api("TidyTellersApi", {
  model: TidyTellers,
  commands: ["OpenTeller", "Join", "Serve", "Pause", "Close"],
  views: [],
  streams: [],
  queries: [],
}) {}
