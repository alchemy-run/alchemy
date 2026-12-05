// Writes a model nobody tuned the prover to: its aggregates, its reactions and
// its rules are picked at random from a seed. The same seed writes the same file.
//
// A model is made of two kinds of aggregate, wired together at random:
//
// - a store holds an amount: it is opened, put into, taken from and closed;
// - a job asks for an amount of a store, and ends done or dropped.
//
// What reacts is picked too: a policy that forwards what one store gives up to
// another, a policy or a saga that takes what a job asks for. Some are written
// carelessly on purpose, so that a share of the rules are false.
//
// Each rule is one of a few shapes, written about whatever the model has. None
// is known to be true: `judge.ts` finds that out, by running the model.

/** A rule as the harness knows it: what it is called, and the kind of thing it says. */
export interface RuleMeta {
  readonly name: string;
  readonly shape: string;
}

/** A command a caller may send, with what each field of its input is. */
export interface CommandMeta {
  readonly tag: string;
  /** `id` of its own aggregate, `ref:<Aggregate>` an id of another, `amount` a whole number above 0. */
  readonly fields: Readonly<Record<string, string>>;
}

export interface Meta {
  readonly seed: number;
  readonly model: string;
  readonly aggregates: ReadonlyArray<string>;
  readonly commands: ReadonlyArray<CommandMeta>;
  readonly rules: ReadonlyArray<RuleMeta>;
  /** What the model is made of, for telling which kinds of model are proved. */
  readonly features: ReadonlyArray<string>;
}

const random = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Store {
  readonly kind: "store";
  readonly name: string;
  readonly guarded: boolean;
  readonly closes: "never" | "empty" | "any";
  readonly cap: number | undefined;
}

interface Job {
  readonly kind: "job";
  readonly name: string;
  readonly store: Store;
  readonly reaction: "none" | "policy" | "saga" | "careless";
}

interface Forward {
  readonly from: Store;
  readonly to: Store;
  readonly target: "same" | "house";
  readonly exact: boolean;
}

const STORES = ["Purse", "Crate", "Depot", "Vat"];
const JOBS = ["Job", "Ticket", "Order"];

export const generate = (seed: number): { readonly source: string; readonly meta: Meta } => {
  const next = random(seed);
  const chance = (p: number) => next() < p;
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;

  const stores: Array<Store> = [];
  const storeCount = 1 + Math.floor(next() * 2);
  for (let i = 0; i < storeCount; i++)
    stores.push({
      kind: "store",
      name: STORES[(seed + i) % STORES.length]!,
      guarded: chance(0.8),
      closes: pick(["never", "empty", "any"] as const),
      cap: chance(0.3) ? pick([50, 100]) : undefined,
    });
  const jobs: Array<Job> = [];
  const jobCount = Math.floor(next() * 3);
  for (let i = 0; i < jobCount; i++)
    jobs.push({
      kind: "job",
      name: JOBS[(seed + i) % JOBS.length]!,
      store: pick(stores),
      reaction: pick(["none", "policy", "saga", "saga", "careless"] as const),
    });
  // In one model of four a job that was dropped can be asked again. Whatever ran for it
  // the first time has run: a saga under its key does not run twice.
  const again = (Math.imul(seed, 2654435761) >>> 0) % 4 === 0 && jobs.length > 0;
  // What a caller can do to a job while it is asked, in two models of three. Where
  // something reacts to a job at once, a job is asked only until that has run: a caller
  // gets there only by landing between the two.
  const meanwhile = (["none", "cancel", "hurry"] as const)[
    ((Math.imul(seed, 2654435761) >>> 8) >>> 0) % 3
  ]!;
  const forwards: Array<Forward> = [];
  if (stores.length > 1 && chance(0.6))
    forwards.push({
      from: stores[0]!,
      to: stores[1]!,
      target: pick(["same", "house"] as const),
      exact: chance(0.8),
    });

  const out: Array<string> = [];
  const commands: Array<CommandMeta> = [];
  const hidden = new Set<string>();
  const features = new Set<string>();
  const layers: Array<string> = [];
  const policies: Array<string> = [];
  const sagas: Array<string> = [];
  const workflow = jobs.some((job) => job.reaction === "saga" || job.reaction === "careless");

  out.push(
    `// Written by bench/corpus/gen.ts from seed ${seed}. Do not edit: run it again.`,
    `import * as Domain from "@alchemy.run/domain";`,
    `import * as Effect from "effect/Effect";`,
    `import * as Layer from "effect/Layer";`,
    `import * as Schema from "effect/Schema";`,
    ...(workflow ? [`import { Activity } from "effect/workflow";`] : []),
    ``,
    `const Amount = Schema.Int.check(Schema.isGreaterThan(0));`,
    `const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);`,
    ``,
  );

  for (const store of stores) {
    const n = store.name;
    const closes = store.closes !== "never";
    out.push(
      `export class ${n}Opened extends Domain.Event("${n}Opened", { amount: Amount }) {}`,
      `export class ${n}Filled extends Domain.Event("${n}Filled", { amount: Amount }) {}`,
      `export class ${n}Drawn extends Domain.Event("${n}Drawn", { amount: Amount }) {}`,
      ...(closes ? [`export class ${n}Closed extends Domain.Event("${n}Closed", {}) {}`] : []),
      `export class ${n}Refused extends Domain.Rejection("${n}Refused", {}) {}`,
      ``,
      `export class Open${n} extends Domain.Command("Open${n}", {`,
      `  input: { id: Schema.String, amount: Amount },`,
      `  events: [${n}Opened],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      `export class Fill${n} extends Domain.Command("Fill${n}", {`,
      `  input: { id: Schema.String, amount: Amount },`,
      `  events: [${n}Filled],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      `export class Draw${n} extends Domain.Command("Draw${n}", {`,
      `  input: { id: Schema.String, amount: Amount },`,
      `  events: [${n}Drawn],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      ...(closes
        ? [
            `export class Close${n} extends Domain.Command("Close${n}", {`,
            `  input: { id: Schema.String },`,
            `  events: [${n}Closed],`,
            `  rejects: [${n}Refused],`,
            `}) {}`,
          ]
        : []),
      ``,
      `export class ${n} extends Domain.Aggregate("${n}", {`,
      `  id: Schema.String,`,
      `  state: Schema.Union([`,
      `    Schema.TaggedStruct("New", {}),`,
      `    Schema.TaggedStruct("Open", { held: Schema.Int }),`,
      ...(closes ? [`    Schema.TaggedStruct("Closed", { held: Schema.Int }),`] : []),
      `  ]),`,
      `  initial: { _tag: "New" },`,
      `  commands: [Open${n}, Fill${n}, Draw${n}${closes ? `, Close${n}` : ""}],`,
      `  keyOf: (cmd) => cmd.id,`,
      `  decide: {`,
      `    Open${n}: (state, command) =>`,
      `      state._tag === "New" ? [new ${n}Opened({ amount: command.amount })] : new ${n}Refused(),`,
      `    Fill${n}: (state, command) =>`,
      `      state._tag === "Open"${store.cap === undefined ? "" : ` && state.held + command.amount <= ${store.cap}`}`,
      `        ? [new ${n}Filled({ amount: command.amount })]`,
      `        : new ${n}Refused(),`,
      `    Draw${n}: (state, command) =>`,
      `      state._tag === "Open"${store.guarded ? " && command.amount <= state.held" : ""}`,
      `        ? [new ${n}Drawn({ amount: command.amount })]`,
      `        : new ${n}Refused(),`,
      ...(closes
        ? [
            `    Close${n}: (state) =>`,
            `      state._tag === "Open"${store.closes === "empty" ? " && state.held === 0" : ""} ? [new ${n}Closed({})] : new ${n}Refused(),`,
          ]
        : []),
      `  },`,
      `  evolve: {`,
      `    ${n}Opened: (_, event) => ({ _tag: "Open" as const, held: event.amount }),`,
      `    ${n}Filled: (state, event) =>`,
      `      state._tag === "Open" ? { ...state, held: state.held + event.amount } : state,`,
      `    ${n}Drawn: (state, event) =>`,
      `      state._tag === "Open" ? { ...state, held: state.held - event.amount } : state,`,
      ...(closes
        ? [
            `    ${n}Closed: (state) =>`,
            `      state._tag === "Open" ? { _tag: "Closed" as const, held: state.held } : state,`,
          ]
        : []),
      `  },`,
      `}) {}`,
      ``,
    );
    commands.push(
      { tag: `Open${n}`, fields: { id: "id", amount: "amount" } },
      { tag: `Fill${n}`, fields: { id: "id", amount: "amount" } },
      { tag: `Draw${n}`, fields: { id: "id", amount: "amount" } },
      ...(closes ? [{ tag: `Close${n}`, fields: { id: "id" } }] : []),
    );
    features.add(store.guarded ? "store" : "store unguarded");
  }

  for (const job of jobs) {
    const n = job.name;
    const s = job.store.name;
    out.push(
      `export class ${n}Asked extends Domain.Event("${n}Asked", { from: Schema.String, amount: Amount }) {}`,
      `export class ${n}Finished extends Domain.Event("${n}Finished", {}) {}`,
      `export class ${n}Dropped extends Domain.Event("${n}Dropped", {}) {}`,
      ...(meanwhile === "cancel"
        ? [`export class ${n}Cancelled extends Domain.Event("${n}Cancelled", {}) {}`]
        : meanwhile === "hurry"
          ? [`export class ${n}Hurried extends Domain.Event("${n}Hurried", {}) {}`]
          : []),
      `export class ${n}Refused extends Domain.Rejection("${n}Refused", {}) {}`,
      ``,
      ...(meanwhile === "cancel"
        ? [
            `export class Cancel${n} extends Domain.Command("Cancel${n}", {`,
            `  input: { id: Schema.String },`,
            `  events: [${n}Cancelled],`,
            `  rejects: [${n}Refused],`,
            `}) {}`,
          ]
        : meanwhile === "hurry"
          ? [
              `export class Hurry${n} extends Domain.Command("Hurry${n}", {`,
              `  input: { id: Schema.String },`,
              `  events: [${n}Hurried],`,
              `  rejects: [${n}Refused],`,
              `}) {}`,
            ]
          : []),
      `export class Ask${n} extends Domain.Command("Ask${n}", {`,
      `  input: { id: Schema.String, from: Schema.String, amount: Amount },`,
      `  events: [${n}Asked],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      `export class Finish${n} extends Domain.Command("Finish${n}", {`,
      `  input: { id: Schema.String },`,
      `  events: [${n}Finished],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      `export class Drop${n} extends Domain.Command("Drop${n}", {`,
      `  input: { id: Schema.String },`,
      `  events: [${n}Dropped],`,
      `  rejects: [${n}Refused],`,
      `}) {}`,
      ``,
      `export class ${n} extends Domain.Aggregate("${n}", {`,
      `  id: Schema.String,`,
      `  state: Schema.Union([`,
      `    Schema.TaggedStruct("New", {}),`,
      `    Schema.TaggedStruct("Asked", { from: Schema.String, amount: Schema.Int, hurried: Schema.Boolean }),`,
      `    Schema.TaggedStruct("Done", { amount: Schema.Int, hurried: Schema.Boolean }),`,
      `    Schema.TaggedStruct("Dropped", {}),`,
      `  ]),`,
      `  initial: { _tag: "New" },`,
      `  commands: [Ask${n}, Finish${n}, Drop${n}${meanwhile === "cancel" ? `, Cancel${n}` : meanwhile === "hurry" ? `, Hurry${n}` : ""}],`,
      `  keyOf: (cmd) => cmd.id,`,
      `  decide: {`,
      `    Ask${n}: (state, command) =>`,
      `      state._tag === "New"${again ? ` || state._tag === "Dropped"` : ""}`,
      `        ? [new ${n}Asked({ from: command.from, amount: command.amount })]`,
      `        : new ${n}Refused(),`,
      `    Finish${n}: (state) => (state._tag === "Asked" ? [new ${n}Finished({})] : new ${n}Refused()),`,
      `    Drop${n}: (state) => (state._tag === "Asked" ? [new ${n}Dropped({})] : new ${n}Refused()),`,
      ...(meanwhile === "cancel"
        ? [
            `    Cancel${n}: (state) => (state._tag === "Asked" ? [new ${n}Cancelled({})] : new ${n}Refused()),`,
          ]
        : meanwhile === "hurry"
          ? [
              `    Hurry${n}: (state) => (state._tag === "Asked" ? [new ${n}Hurried({})] : new ${n}Refused()),`,
            ]
          : []),
      `  },`,
      `  evolve: {`,
      `    ${n}Asked: (_, event) => ({ _tag: "Asked" as const, from: event.from, amount: event.amount, hurried: false }),`,
      `    ${n}Finished: (state) =>`,
      `      state._tag === "Asked" ? { _tag: "Done" as const, amount: state.amount, hurried: state.hurried } : state,`,
      `    ${n}Dropped: () => ({ _tag: "Dropped" as const }),`,
      ...(meanwhile === "cancel"
        ? [`    ${n}Cancelled: () => ({ _tag: "Dropped" as const }),`]
        : meanwhile === "hurry"
          ? [
              `    ${n}Hurried: (state) => (state._tag === "Asked" ? { ...state, hurried: true } : state),`,
            ]
          : []),
      `  },`,
      `}) {}`,
      ``,
    );
    commands.push({ tag: `Ask${n}`, fields: { id: "id", from: `ref:${s}`, amount: "amount" } });
    if (meanwhile === "cancel") commands.push({ tag: `Cancel${n}`, fields: { id: "id" } });
    if (meanwhile === "hurry") commands.push({ tag: `Hurry${n}`, fields: { id: "id" } });
    if (meanwhile !== "none")
      features.add(`job can be ${meanwhile === "cancel" ? "cancelled" : "hurried"}`);
    // Where something reacts to a job, callers only ask: what ends it is the reaction's.
    if (job.reaction === "none" || job.reaction === "policy")
      commands.push(
        { tag: `Finish${n}`, fields: { id: "id" } },
        { tag: `Drop${n}`, fields: { id: "id" } },
      );
    if (job.reaction === "policy") {
      features.add("policy across aggregates");
      policies.push(`${n}Taker`);
      layers.push(`${n}TakerLive`);
      out.push(
        `/** Whenever a ${n} is asked, what it asks for is drawn, and it is finished or dropped. */`,
        `export class ${n}Taker extends Domain.Policy("${n}Taker", { from: ${n}, on: [${n}Asked] }) {}`,
        ``,
        `export const ${n}TakerLive = ${n}Taker.toLayer(`,
        `  Effect.gen(function* () {`,
        `    const stores = yield* ${s};`,
        `    const jobs = yield* ${n};`,
        `    return Effect.fn(function* ({ source, event }) {`,
        `      const took = yield* stores.send(new Draw${s}({ id: event.from, amount: event.amount })).pipe(`,
        `        Effect.map(() => true),`,
        `        Effect.catchTag("${s}Refused", () => Effect.succeed(false)),`,
        `      );`,
        `      yield* jobs`,
        `        .send(took ? new Finish${n}({ id: source.id }) : new Drop${n}({ id: source.id }))`,
        `        .pipe(Effect.catchTag("${n}Refused", () => Effect.void));`,
        `    });`,
        `  }),`,
        `);`,
        ``,
      );
    }
    if (job.reaction === "saga" || job.reaction === "careless") {
      features.add(job.reaction === "saga" ? "saga" : "saga careless");
      sagas.push(`${n}Run`);
      policies.push(`${n}Runner`);
      layers.push(`${n}RunLive`, `${n}RunnerLive`);
      out.push(
        `/** Runs a ${n}: draws what it asks for, and records on it how that went. */`,
        `export class ${n}Run extends Domain.Saga("${n}Run", {`,
        `  key: Schema.String,`,
        `  input: { job: Schema.String, from: Schema.String, amount: Amount },`,
        `}) {}`,
        ``,
        `export const ${n}RunLive = ${n}Run.toLayer(`,
        `  Effect.gen(function* () {`,
        `    const stores = yield* ${s};`,
        `    const jobs = yield* ${n};`,
        `    return Effect.fn(function* ({ job, from, amount }) {`,
        `      const took = yield* Activity.make({`,
        `        name: "draw",`,
        `        success: Schema.Boolean,`,
        `        execute: stores.send(new Draw${s}({ id: from, amount })).pipe(`,
        `          Effect.map(() => true),`,
        `          Effect.catchTag("${s}Refused", () => Effect.succeed(false)),`,
        `        ),`,
        `      });`,
        ...(job.reaction === "careless" ? [`      if (!took) return;`] : []),
        `      yield* Activity.make({`,
        `        name: "record",`,
        `        execute: (${
          job.reaction === "careless"
            ? `jobs.send(new Finish${n}({ id: job }))`
            : `took ? jobs.send(new Finish${n}({ id: job })) : jobs.send(new Drop${n}({ id: job }))`
        }).pipe(`,
        `          Effect.asVoid,`,
        `          Effect.catchTag("${n}Refused", () => Effect.void),`,
        `        ),`,
        `      });`,
        `    });`,
        `  }),`,
        `);`,
        ``,
        `export class ${n}Runner extends Domain.Policy("${n}Runner", { from: ${n}, on: [${n}Asked] }) {}`,
        ``,
        `export const ${n}RunnerLive = ${n}Runner.toLayer(`,
        `  Effect.gen(function* () {`,
        `    const runs = yield* ${n}Run;`,
        `    return Effect.fn(function* ({ source, event }) {`,
        `      yield* runs.start(source, { job: source.id, from: event.from, amount: event.amount });`,
        `    });`,
        `  }),`,
        `);`,
        ``,
      );
    }
    if (job.reaction === "none") features.add("job by hand");
    if (again) features.add("job asked again");
  }

  for (const forward of forwards) {
    const f = forward.from.name;
    const t = forward.to.name;
    features.add("policy forwards");
    policies.push(`${f}To${t}`);
    layers.push(`${f}To${t}Live`);
    out.push(
      `/** Whenever a ${f} is drawn from, what was drawn is put into a ${t}. */`,
      `export class ${f}To${t} extends Domain.Policy("${f}To${t}", { from: ${f}, on: [${f}Drawn] }) {}`,
      ``,
      `export const ${f}To${t}Live = ${f}To${t}.toLayer(`,
      `  Effect.gen(function* () {`,
      `    const stores = yield* ${t};`,
      `    return Effect.fn(function* ({ ${forward.target === "same" ? "source, " : ""}event }) {`,
      `      yield* stores`,
      `        .send(new Fill${t}({ id: ${forward.target === "same" ? "source.id" : `"house"`}, amount: event.amount${forward.exact ? "" : " + 1"} }))`,
      `        .pipe(Effect.catchTag("${t}Refused", () => Effect.void));`,
      `    });`,
      `  }),`,
      `);`,
      ``,
    );
  }

  // Some commands are kept from callers: only what reacts sends them.
  for (const store of stores) {
    const drawnByReaction = jobs.some((job) => job.store === store && job.reaction !== "none");
    if (drawnByReaction && chance(0.6)) hidden.add(`Draw${store.name}`);
    if (forwards.some((forward) => forward.to === store) && chance(0.4))
      hidden.add(`Fill${store.name}`);
  }
  const callers = commands.filter((command) => !hidden.has(command.tag));

  const rules: Array<RuleMeta & { readonly body: string }> = [];
  const rule = (name: string, shape: string, body: string) => rules.push({ name, shape, body });
  const held = (n: string) =>
    `total(m.${n}.map((each) => (each.state._tag === "New" ? 0 : each.state.held)))`;
  const events = (n: string, tag: string) =>
    `total(m.${n}.flatMap((each) => each.events.flatMap((event) => (event._tag === "${tag}" ? [event.amount] : []))))`;
  const count = (n: string, tag: string) =>
    `m.${n}.flatMap((each) => each.events).filter((event) => event._tag === "${tag}").length`;

  for (const store of stores) {
    const n = store.name;
    rule(
      `${n}NeverOverdrawn`,
      "each: a bound on a field",
      `m.${n}.every((each) => each.state._tag === "New" || each.state.held >= 0)`,
    );
    if (store.cap !== undefined)
      rule(
        `${n}UnderItsCap`,
        "each: a bound on a field",
        `m.${n}.every((each) => each.state._tag !== "Open" || each.state.held <= ${store.cap})`,
      );
    if (store.closes !== "never")
      rule(
        `${n}ClosedEmpty`,
        "each: a field in one state",
        `m.${n}.every((each) => each.state._tag !== "Closed" || each.state.held === 0)`,
      );
    rule(
      `${n}HoldsWhatCameIn`,
      "sum: states against events",
      `${held(n)} === ${events(n, `${n}Opened`)} + ${events(n, `${n}Filled`)} - ${events(n, `${n}Drawn`)}`,
    );
    if (store.closes !== "never")
      rule(
        `${n}ClosedCount`,
        "count: states against events",
        `m.${n}.filter((each) => each.state._tag === "Closed").length === ${count(n, `${n}Closed`)}`,
      );
    if (chance(0.5))
      rule(
        `${n}DrawsNoMoreThanFills`,
        "sum: events against events",
        `${events(n, `${n}Drawn`)} <= ${events(n, `${n}Opened`)} + ${events(n, `${n}Filled`)}`,
      );
  }
  for (const job of jobs) {
    const n = job.name;
    const s = job.store.name;
    rule(
      `No${n}LeftAsked`,
      "each: never in a state",
      `m.${n}.every((each) => each.state._tag !== "Asked")`,
    );
    rule(
      `${n}DoneAsksSomething`,
      "each: a bound on a field",
      `m.${n}.every((each) => each.state._tag !== "Done" || each.state.amount > 0)`,
    );
    rule(
      `${n}DoneWasDrawn`,
      "sum: across aggregates",
      `total(m.${n}.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) <= ${events(s, `${s}Drawn`)}`,
    );
    if (meanwhile === "cancel")
      rule(`${n}NeverCancelled`, "count: nothing of a kind", `${count(n, `${n}Cancelled`)} === 0`);
    if (meanwhile === "hurry")
      rule(
        `No${n}DoneInAHurry`,
        "each: never in a state",
        `m.${n}.every((each) => each.state._tag !== "Done" || !each.state.hurried)`,
      );
    // True only where nothing but the reaction draws, and it draws once for each job: a
    // step run twice draws twice.
    rule(
      `${n}DoneIsWhatWasDrawn`,
      "sum: across aggregates, equal",
      `total(m.${n}.map((each) => (each.state._tag === "Done" ? each.state.amount : 0))) === ${events(s, `${s}Drawn`)}`,
    );
    rule(
      `${n}EndsOnce`,
      "count: events against events",
      `${count(n, `${n}Finished`)} + ${count(n, `${n}Dropped`)} <= ${count(n, `${n}Asked`)}`,
    );
    rule(
      `${n}AskedOfAStore`,
      "exists: one among another aggregate",
      `m.${n}.every((each) => each.state._tag !== "Done" || m.${s}.some((store) => store.state._tag !== "New"))`,
    );
  }
  for (const forward of forwards) {
    const f = forward.from.name;
    const t = forward.to.name;
    rule(
      `${t}FilledNoMoreThan${f}Drawn`,
      "sum: across aggregates",
      `${events(t, `${t}Filled`)} <= ${events(f, `${f}Drawn`)}`,
    );
    if (forward.target === "same")
      rule(
        `${t}MirrorsA${f}`,
        "exists: one among another aggregate",
        `m.${t}.every((each) => each.state._tag === "New" || m.${f}.some((other) => other.id === each.id))`,
      );
  }

  const model = `G${seed}`;
  out.push(
    `export class ${model} extends Domain.Model("${model}", {`,
    `  aggregates: [${[...stores, ...jobs].map((each) => each.name).join(", ")}],`,
    ...(policies.length > 0 ? [`  policies: [${policies.join(", ")}],`] : []),
    ...(sagas.length > 0 ? [`  sagas: [${sagas.join(", ")}],`] : []),
    `  invariants: {`,
    ...rules.map((each) => `    ${each.name}: (m) =>\n      ${each.body},`),
    `  },`,
    `}) {}`,
    ``,
    `export class ${model}Api extends Domain.Api("${model}Api", {`,
    `  model: ${model},`,
    `  commands: [${callers.map((command) => `"${command.tag}"`).join(", ")}],`,
    `  views: [],`,
    `  streams: [],`,
    `  queries: [],`,
    `}) {}`,
    ``,
    layers.length > 0
      ? `export const Live = Layer.mergeAll(${layers.join(", ")});`
      : `export const Live = undefined;`,
    ``,
  );

  return {
    source: out.join("\n"),
    meta: {
      seed,
      model,
      aggregates: [...stores, ...jobs].map((each) => each.name),
      commands: callers,
      rules: rules.map(({ name, shape }) => ({ name, shape })),
      features: [...features].sort(),
    },
  };
};
