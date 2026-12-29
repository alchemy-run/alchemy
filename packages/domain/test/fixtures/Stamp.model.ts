import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const By = Schema.Literals(["clerk", "manager"]);

export class Stamped extends Domain.Event("Stamped", { by: By }) {}
export class Filed extends Domain.Event("Filed", {}) {}
export class NotYours extends Domain.Rejection("NotYours") {}

export class Stamp extends Domain.Command("Stamp", {
  input: { id: Schema.String, by: By },
  events: [Stamped],
}) {}
export class File extends Domain.Command("File", {
  input: { id: Schema.String },
  events: [Filed],
}) {}

/**
 * A form, stamped and filed. What it says of each change reads the events the command
 * recorded: who stamped it is in the event, and nowhere in the state.
 */
export class Form extends Domain.Aggregate("Form", {
  id: Schema.String,
  state: Schema.Struct({ stamps: Schema.Int, filed: Schema.Boolean }),
  initial: { stamps: 0, filed: false },
  transitions: {
    /** So: the only event that adds a stamp is a stamp. */
    AStampIsRecordedForEachOne: ({ before, after, events }) =>
      after.stamps === before.stamps || events.some((event) => event._tag === "Stamped"),
    /** So: each command records one event. */
    EachCommandRecordsOne: ({ events }) => events.length === 1,
    /** Not so: a clerk stamps too. */
    OnlyAManagerStamps: ({ events }) =>
      events.every((event) => event._tag !== "Stamped" || event.by === "manager"),
  },
  commands: [Stamp, File],
  keyOf: (cmd) => cmd.id,
  decide: {
    Stamp: (_, cmd) => [Stamped.make({ by: cmd.by })],
    File: () => [Filed.make({})],
  },
  evolve: {
    Stamped: (form) => ({ ...form, stamps: form.stamps + 1 }),
    Filed: (form) => ({ ...form, filed: true }),
  },
}) {}

export class Office extends Domain.Model("Office", { aggregates: [Form] }) {}

export class OfficeApi extends Domain.Api("OfficeApi", {
  model: Office,
  commands: ["Stamp", "File"],
  views: [],
  streams: [],
  queries: [],
}) {}
