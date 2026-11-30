import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// A diary that writes down the UTC day of its last entry: a model whose
// `decide` reads `now` and records what it read. The day written tells the
// time a sequence was searched at from the time it is run at as a story.

const DAY_MS = 86_400_000;

export class EntryWritten extends Domain.Event("EntryWritten", { day: Schema.Int }) {}

export class WriteEntry extends Domain.Command("WriteEntry", {
  input: {},
  events: [EntryWritten],
}) {}

export class Diary extends Domain.Aggregate("Diary", {
  id: Schema.String,
  state: Schema.Struct({ day: Schema.Int }),
  initial: { day: -1 },
  commands: [WriteEntry],
  keyOf: () => "diary",
  decide: {
    WriteEntry: Effect.fn("Diary.WriteEntry")(function* (_diary, _cmd, { now }) {
      return [EntryWritten.make({ day: Math.floor(DateTime.toEpochMillis(now) / DAY_MS) })];
    }),
  },
  evolve: { EntryWritten: (_diary, event) => ({ day: event.day }) },
}) {}

export class Diaries extends Domain.Model("Diaries", { aggregates: [Diary] }) {}

export class DiaryApi extends Domain.Api("DiaryApi", {
  model: Diaries,
  commands: ["WriteEntry"],
  views: [],
  streams: [],
  queries: [],
}) {}
