import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// A card keeps who wrote it. Each decision here keys the card by two fields
// of its command together, so the id is one `keyOf` computes, not an input.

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

/** Writes over a card somebody else wrote. */
export class WritingCard extends Domain.Decision(WriteCard, {
  reads: { card: Card },
  keyOf: (cmd: WriteCard) => ({ card: `${cmd.boardId}/${cmd.cardId}` }),
  decide: ({ card }, cmd) => [card.record(CardWritten.make({ by: cmd.by }))],
}) {}

/** Writes a card again under the author it has, and leaves a card nobody wrote alone. */
export class RewritingCard extends Domain.Decision(WriteCard, {
  reads: { card: Card },
  keyOf: (cmd: WriteCard) => ({ card: `${cmd.boardId}/${cmd.cardId}` }),
  decide: ({ card }) =>
    card.state.by === "" ? [] : [card.record(CardWritten.make({ by: card.state.by }))],
}) {}

/** Reads two cards by ids it computes, and writes over the second. */
export class WritingSecondCard extends Domain.Decision(WriteCard, {
  reads: { spare: Card, card: Card },
  keyOf: (cmd: WriteCard) => ({
    spare: `spare/${cmd.boardId}/${cmd.cardId}`,
    card: `${cmd.boardId}/${cmd.cardId}`,
  }),
  decide: ({ card }, cmd) => [card.record(CardWritten.make({ by: cmd.by }))],
}) {}
