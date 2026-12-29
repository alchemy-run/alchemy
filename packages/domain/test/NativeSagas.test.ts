import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// What a proof takes of a saga: what it had done before it sent a command, and what stayed so
// of the instance it runs for. The model is written again with one thing changed, each time
// something the proof rests on, and a rule that no longer holds has to be found broken.

const fixtures = new URL("./fixtures/", import.meta.url);
const scratch = new URL("./fixtures/.sagas/", import.meta.url);
const source = fs.readFileSync(new URL("Fare.model.ts", fixtures), "utf8");

const OPENED = "DoneMeansATillWasOpened";
const DRAWN = "DoneWasDrawn";
const EXACT = "DoneIsWhatWasDrawn";

type Change = readonly [from: string, to: string];

const check = (name: string, changes: ReadonlyArray<Change>) =>
  Effect.gen(function* () {
    let text = source;
    for (const [from, to] of changes) {
      expect(text.split(from).length, `${name}: ${from} is there once`).toBe(2);
      text = text.replace(from, () => to);
    }
    fs.mkdirSync(scratch, { recursive: true });
    const file = new URL(`${name}.model.ts`, scratch);
    fs.writeFileSync(file, text);
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, never>;
    const report = yield* Native.check(module.Fares!, {
      source: file,
      apis: [module.FaresApi!],
      cache: false,
      limit: 100_000,
    });
    expect(report.unread ?? [], name).toEqual([]);
    expect(report.refuted ?? [], name).toEqual([]);
    const { AFareIsFinished, ...rules } = Object.fromEntries(
      report.rules.map((rule) => [rule.name, rule.standing]),
    ) as Record<string, string>;
    // A fare can be finished: of a model nothing happens in, every rule holds.
    expect(AFareIsFinished, name).toBe("reached");
    return rules;
  });

const record = `execute: (took
          ? fares.send(new FinishFare({ id: fare }))
          : fares.send(new DropFare({ id: fare }))
        )`;
const draw = `execute: tills.send(new DrawTill({ id: from, amount })).pipe(
          Effect.map(() => true),
          Effect.catchTag("TillRefused", () => Effect.succeed(false)),
        ),`;

/** Each change, with the rules it leaves false. The others may be proved, or not. */
const changed: Record<
  string,
  { readonly changes: ReadonlyArray<Change>; readonly broken: ReadonlyArray<string> }
> = {
  // The fare is finished whether or not the till gave anything.
  "finished-when-refused": {
    changes: [[record, "execute: fares.send(new FinishFare({ id: fare }))"]],
    broken: [OPENED, DRAWN, EXACT],
  },
  // The two ways are the wrong way round.
  "finished-the-wrong-way": {
    changes: [["execute: (took\n", "execute: (!took\n"]],
    broken: [OPENED, DRAWN, EXACT],
  },
  // It is drawn some time later: the fare is finished with nothing drawn yet, or ever.
  "drawn-later": {
    changes: [
      [
        draw,
        `execute: tills.schedule(new DrawTill({ id: from, amount }), { after: "1 hour" }).pipe(
          Effect.map(() => true),
        ),`,
      ],
    ],
    broken: [OPENED, DRAWN, EXACT],
  },
  // The policy draws beside the saga it starts, and does not know that it was refused.
  "drawn-beside-the-saga": {
    changes: [
      [draw, "execute: Effect.succeed(true),"],
      [
        `    const runs = yield* FareRun;
    return Effect.fn(function* ({ source, event }) {
`,
        `    const runs = yield* FareRun;
    const tills = yield* Till;
    return Effect.fn(function* ({ source, event }) {
      yield* tills
        .send(new DrawTill({ id: event.from, amount: event.amount }))
        .pipe(Effect.catchTag("TillRefused", () => Effect.void));
`,
      ],
    ],
    broken: [OPENED, DRAWN, EXACT],
  },
  // What the till had come to does not last: it can be as if it was never opened.
  "till-is-new-again": {
    changes: [
      ['TillShut: () => ({ _tag: "Shut" as const })', 'TillShut: () => ({ _tag: "New" as const })'],
    ],
    broken: [OPENED],
  },
  // A caller finishes a fare nothing was drawn for.
  "finished-by-a-caller": {
    changes: [
      [
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare"]',
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare", "FinishFare"]',
      ],
    ],
    broken: [OPENED, DRAWN, EXACT],
  },
  // A caller drops a fare that was drawn for.
  "dropped-by-a-caller": {
    changes: [
      [
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare"]',
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare", "DropFare"]',
      ],
    ],
    broken: [EXACT],
  },
  // A fare dropped by a caller is asked for again, for more: the first run finishes it.
  "asked-again": {
    changes: [
      [
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare"]',
        'commands: ["OpenTill", "ShutTill", "AskFare", "HurryFare", "DropFare"]',
      ],
      [
        `AskFare: (state, command) =>
      state._tag === "New"`,
        `AskFare: (state, command) =>
      state._tag === "New" || state._tag === "Dropped"`,
      ],
    ],
    broken: [DRAWN, EXACT],
  },
  // What was asked for changes while the saga runs.
  "hurried-costs-more": {
    changes: [
      ["{ ...state, hurried: true }", "{ ...state, hurried: true, amount: state.amount + 1 }"],
    ],
    broken: [DRAWN, EXACT],
  },
  // A saga finishes the fare it was told of, and it was told of another.
  "finishes-another": {
    changes: [["{ fare: source.id, from: event.from,", "{ fare: event.from, from: event.from,"]],
    broken: [DRAWN, EXACT],
  },
  // It draws less than it was asked for.
  "draws-one": {
    changes: [["new DrawTill({ id: from, amount })", "new DrawTill({ id: from, amount: 1 })"]],
    broken: [DRAWN, EXACT],
  },
  // It draws twice.
  "draws-twice": {
    changes: [
      [
        `      yield* Activity.make({
        name: "record",`,
        `      yield* Activity.make({
        name: "again",
        execute: tills
          .send(new DrawTill({ id: from, amount }))
          .pipe(Effect.asVoid, Effect.catchTag("TillRefused", () => Effect.void)),
      });
      yield* Activity.make({
        name: "record",`,
      ],
    ],
    broken: [EXACT],
  },
  // Something else finishes a fare: a policy, of the fare it was told was hurried.
  "finished-by-a-policy": {
    changes: [
      [
        "export class Fares extends",
        `export class Hurrier extends Domain.Policy("Hurrier", { from: Fare, on: [FareHurried] }) {}

export const HurrierLive = Hurrier.toLayer(
  Effect.gen(function* () {
    const fares = yield* Fare;
    return Effect.fn(function* ({ source }) {
      yield* fares
        .send(new FinishFare({ id: source.id }))
        .pipe(Effect.catchTag("FareRefused", () => Effect.void));
    });
  }),
);

export class Fares extends`,
      ],
      ["policies: [FareRunner]", "policies: [FareRunner, Hurrier]"],
      [
        "Layer.mergeAll(FareRunLive, FareRunnerLive)",
        "Layer.mergeAll(FareRunLive, FareRunnerLive, HurrierLive)",
      ],
    ],
    broken: [OPENED, DRAWN, EXACT],
  },
};

it.effect(
  "a rule that holds by what a saga had done is proved",
  () =>
    Effect.gen(function* () {
      expect(yield* check("as-written", [])).toEqual({
        [OPENED]: "proved",
        [DRAWN]: "proved",
        [EXACT]: "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  240_000,
);

for (const [name, { changes, broken }] of Object.entries(changed))
  it.effect(
    `with one thing changed, what no longer holds is broken: ${name}`,
    () =>
      Effect.gen(function* () {
        const stands = yield* check(name, changes);
        expect(Object.fromEntries(broken.map((rule) => [rule, stands[rule]]))).toEqual(
          Object.fromEntries(broken.map((rule) => [rule, "broken"])),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    240_000,
  );
