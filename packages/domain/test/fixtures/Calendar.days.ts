import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Turned extends Domain.Event("Turned", { day: Schema.String }) {}
export class Turn extends Domain.Command("Turn", {
  input: { id: Schema.String },
  events: [Turned],
  rejects: [],
}) {}

/** A page that holds the day it was last turned on, as the clock gave it. */
export class Page extends Domain.Aggregate("Page", {
  id: Schema.String,
  state: Schema.Struct({ day: Schema.String }),
  initial: { day: "" },
  commands: [Turn],
  keyOf: (cmd) => cmd.id,
  decide: {
    Turn: (_page, _cmd, { now }) => [new Turned({ day: DateTime.formatIsoDateUtc(now) })],
  },
  evolve: { Turned: (_page, event) => ({ day: event.day }) },
}) {}

/**
 * Days at the edges of the calendar, each by how many days after the first of 2026 it is,
 * which is where the engine's clock starts: the ends of a year, and the end of February in a
 * year that has a twenty-ninth and in one that has none, 2100 among them.
 */
export const days: ReadonlyArray<readonly [number, string]> = [
  [0, "2026-01-01"],
  [58, "2026-02-28"],
  [59, "2026-03-01"],
  [364, "2026-12-31"],
  [365, "2027-01-01"],
  [789, "2028-02-29"],
  [790, "2028-03-01"],
  [27027, "2099-12-31"],
  [27086, "2100-02-28"],
  [27087, "2100-03-01"],
  [136659, "2400-02-29"],
];

/** A page turned on each of those days holds that day: each is looked for by its name. */
export class Calendar extends Domain.Model("Calendar", {
  aggregates: [Page],
  sometimes: {
    Turns20260101: (calendar) => calendar.Page.some((page) => page.state.day === "2026-01-01"),
    Turns20260228: (calendar) => calendar.Page.some((page) => page.state.day === "2026-02-28"),
    Turns20260301: (calendar) => calendar.Page.some((page) => page.state.day === "2026-03-01"),
    Turns20261231: (calendar) => calendar.Page.some((page) => page.state.day === "2026-12-31"),
    Turns20270101: (calendar) => calendar.Page.some((page) => page.state.day === "2027-01-01"),
    Turns20280229: (calendar) => calendar.Page.some((page) => page.state.day === "2028-02-29"),
    Turns20280301: (calendar) => calendar.Page.some((page) => page.state.day === "2028-03-01"),
    Turns20991231: (calendar) => calendar.Page.some((page) => page.state.day === "2099-12-31"),
    Turns21000228: (calendar) => calendar.Page.some((page) => page.state.day === "2100-02-28"),
    Turns21000301: (calendar) => calendar.Page.some((page) => page.state.day === "2100-03-01"),
    Turns24000229: (calendar) => calendar.Page.some((page) => page.state.day === "2400-02-29"),
  },
}) {}

export class CalendarApi extends Domain.Api("CalendarApi", {
  model: Calendar,
  commands: ["Turn"],
  views: [],
  streams: [],
  queries: [],
}) {}
