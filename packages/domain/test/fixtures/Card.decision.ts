import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class CardWritten extends Domain.Event("CardWritten", { by: Schema.String }) {}

/** A card on a board. Once somebody has written it, it keeps its author. */
export class Card extends Domain.Aggregate("Card", {
  id: Schema.String,
  state: Schema.Struct({ by: Schema.String }),
  initial: { by: "" },
  transitions: {
    ACardKeepsItsAuthor: ({ before, after }) => before.by === "" || after.by === before.by,
  },
  events: [CardWritten],
  evolve: { CardWritten: (_card, event) => ({ by: event.by }) },
}) {}

export class WriteCard extends Domain.Command("WriteCard", {
  input: { boardId: Schema.String, cardId: Schema.String, by: Schema.String },
  events: [CardWritten],
  rejects: [],
}) {}

/** Writes over a card somebody else wrote, on purpose. Its key is made of two fields of the command. */
export class WritingCard extends Domain.Decision(WriteCard, {
  reads: { card: Card },
  keyOf: (cmd) => ({ card: `${cmd.boardId}/${cmd.cardId}` }),
  decide: ({ card }, cmd) => [card.record(CardWritten.make({ by: cmd.by }))],
}) {}

/** Writes a card again under the author it has, and leaves a card nobody wrote alone. It is right. */
export class RewritingCard extends Domain.Decision(WriteCard, {
  reads: { card: Card },
  keyOf: (cmd) => ({ card: `${cmd.boardId}/${cmd.cardId}` }),
  decide: ({ card }) =>
    card.state.by === "" ? [] : [card.record(CardWritten.make({ by: card.state.by }))],
}) {}

/** Reads two cards by ids it builds from the command, and writes over the second. */
export class WritingSecondCard extends Domain.Decision(WriteCard, {
  reads: { spare: Card, card: Card },
  keyOf: (cmd) => ({
    spare: `spare/${cmd.boardId}/${cmd.cardId}`,
    card: `${cmd.boardId}/${cmd.cardId}`,
  }),
  decide: ({ card }, cmd) => [card.record(CardWritten.make({ by: cmd.by }))],
}) {}

/** Cards written by a decision that keeps their author. */
export class Rewrites extends Domain.Model("Rewrites", {
  aggregates: [Card],
  decisions: [RewritingCard],
}) {}

export class RewritesApi extends Domain.Api("RewritesApi", {
  model: Rewrites,
  commands: ["WriteCard"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** Cards written by a decision that reads two of them. */
export class Spares extends Domain.Model("Spares", {
  aggregates: [Card],
  decisions: [WritingSecondCard],
}) {}

export class SparesApi extends Domain.Api("SparesApi", {
  model: Spares,
  commands: ["WriteCard"],
  views: [],
  streams: [],
  queries: [],
}) {}

const Small = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }));

export class Counted extends Domain.Event("Counted", { after: Small }) {}

export class Full extends Domain.Rejection("Full") {}

export class Count extends Domain.Command("Count", {
  input: { id: Schema.String },
  events: [Counted],
  rejects: [Full],
}) {}

export class Counter extends Domain.Aggregate("Counter", {
  id: Schema.String,
  state: Schema.Struct({ n: Small }),
  initial: { n: 0 },
  events: [Counted],
  evolve: { Counted: (_, event) => ({ n: event.after }) },
}) {}

/** Counts to ten and stops. It is right: its key is the command's id behind a prefix. */
export class Counting extends Domain.Decision(Count, {
  reads: { counter: Counter },
  keyOf: (cmd) => ({ counter: `counter/${cmd.id}` }),
  decide: ({ counter }) =>
    counter.state.n >= 10
      ? Full.make()
      : [counter.record(Counted.make({ after: counter.state.n + 1 }))],
}) {}
