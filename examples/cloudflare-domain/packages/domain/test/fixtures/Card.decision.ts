import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// A card that keeps who wrote it, and a decision that writes over a card
// somebody else wrote. The decision keys the card by two fields of its
// command together.

export class CardWritten extends Domain.Event("CardWritten", { by: Schema.String }) {}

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

export class WritingCard extends Domain.Decision(WriteCard, {
  reads: { card: Card },
  keyOf: (cmd: WriteCard) => ({ card: `${cmd.boardId}/${cmd.cardId}` }),
  decide: ({ card }, cmd) => [card.record(CardWritten.make({ by: cmd.by }))],
}) {}
