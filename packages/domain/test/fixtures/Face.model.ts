import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const By = Schema.Int.check(Schema.isBetween({ minimum: -7, maximum: 7 }));
const Name = Schema.String.check(Schema.isMaxLength(2));
const SIZES = [12, 24, 60];

export class Turned extends Domain.Event("Turned", { by: By, name: Name }) {}

export class Turn extends Domain.Command("Turn", {
  input: { id: Schema.String, by: By, name: Name },
  events: [Turned],
}) {}

/**
 * A dial of twelve places: turned either way, it keeps where it stands, what is left of
 * that on a face of five, and a label made of the name it was last turned under.
 */
export class Face extends Domain.Aggregate("Face", {
  id: Schema.String,
  state: Schema.Struct({
    at: Schema.Int,
    left: Schema.Int,
    label: Schema.String,
    turned: Schema.Boolean,
  }),
  initial: { at: 0, left: 0, label: "dial-", turned: false },
  invariants: {
    // What is left of a number divided keeps the number's sign: within the size either way.
    StaysOnTheFace: (dial) => dial.at > -SIZES[0]! && dial.at < SIZES[0]!,
    LeftIsWithinFive: (dial) => dial.left > -5 && dial.left < 5,
    // Not so: what is left of a number below nothing is below nothing.
    LeftIsNotBelowNothing: (dial) => dial.left >= 0,
    // A text with a value written into it.
    LabelSaysDial: (dial) => dial.label.startsWith("dial-"),
    LabelIsShort: (dial) => dial.label.length <= 7,
    // Not so: the name is written after the word, and the label is longer for it.
    LabelIsOnlyTheWord: (dial) => dial.label === "dial-",
  },
  commands: [Turn],
  keyOf: (cmd) => cmd.id,
  decide: { Turn: (_, command) => [new Turned({ by: command.by, name: command.name })] },
  evolve: {
    Turned: (dial, event) => ({
      at: (dial.at + event.by) % SIZES[0]!,
      left: event.by % 5,
      label: `dial-${event.name}`,
      turned: true,
    }),
  },
}) {}

export class Faces extends Domain.Model("Faces", { aggregates: [Face] }) {}

export class FacesApi extends Domain.Api("FacesApi", {
  model: Faces,
  commands: ["Turn"],
  views: [],
  streams: [],
  queries: [],
}) {}
