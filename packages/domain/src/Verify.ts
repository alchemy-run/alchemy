import * as Symbolic from "@alchemy.run/symbolic/Symbolic";
/**
 * Verifies a model: one call that proves what can be proved, searches for a
 * sequence that breaks the rest, and runs every sequence it finds on the real
 * model in memory.
 *
 * - An aggregate's invariants and transitions are proved for every state and
 *   every input, where a solver can decide them.
 * - The others, the model's invariants and what it says holds in the end are
 *   checked in every sequence of a few commands callers can send, with the
 *   policies, sagas, views and schedules that follow, every answer an
 *   external system may give, each event delivered twice, and the reactions
 *   that wait together run in every order.
 * - With a `Story` runner, each sequence found is run again on the real
 *   model: the policies, sagas and views the explorer read then do what it
 *   read, or the report says where they do not.
 *
 * It uses `z3-solver` and `oxc-parser`, which are loaded only when it runs, and runs under
 * Node.
 */
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Aggregate from "./Aggregate.ts";
import type * as Api from "./Api.ts";
import * as Explore from "./Explore.ts";
import type * as ModelSearch from "./Explore/internal/ModelSearch.ts";
import * as Script from "./Explore/internal/Script.ts";
import * as Implemented from "./Implemented.ts";
import type * as Model from "./Model.ts";
import { Internals } from "./Model.ts";
import * as Native from "./Native.ts";
import * as Prove from "./Prove.ts";
import * as Lock from "./Prove/internal/Lock.ts";
import { Story } from "./Story.ts";
import * as Confirm from "./Verify/internal/Confirm.ts";
import * as Handlers from "./Verify/internal/Handlers.ts";
import * as Histories from "./Verify/internal/Histories.ts";
import * as Recorded from "./Verify/internal/Recorded.ts";

export interface ReplayOptions extends Prove.Reading {
  /** The Apis callers reach the model through: their commands are the ones a sequence is made of. */
  readonly apis: ReadonlyArray<Api.Any>;
  /**
   * The file the model is declared in. Left out, it is found from the test
   * file that calls: the file it imports, directly or not, that declares the
   * model.
   */
  readonly source?: URL | string;
  /**
   * A story runner for the model: `Story.make(Bank, { layer, stub })`. Each
   * sequence found is run with it on the real model in memory. The external
   * systems the model calls must be in `stub`, so the run gives them the
   * answers the solver picked.
   */
  readonly story?: (...steps: ReadonlyArray<never>) => Effect.Effect<void, unknown, never>;
  /**
   * The most commands callers send in a sequence.
   * @default 2
   */
  readonly depth?: number;
  /**
   * The most sequences to run before stopping.
   * @default 100000
   */
  readonly budget?: number;
  /**
   * The most instances of one aggregate callers address in a sequence.
   * @default 2
   */
  readonly instances?: number;
  /** The ways delivery goes wrong that every sequence is run with: both, unless turned off. */
  readonly faults?: Explore.ModelOptions["faults"];
  /** Run the longest sequences in several processes at once: see `Explore.ModelOptions.workers`. */
  readonly workers?: Explore.ModelOptions["workers"];
  /**
   * Longer sequences to run after every short one, each a walk of commands
   * picked at random: 200 of up to 12 commands, unless said otherwise. The
   * same `seed` picks the same walks. `{ count: 0 }` runs none.
   */
  readonly walks?: Explore.ModelOptions["walks"];
  /** What a pass may leave undone. */
  readonly allow?: Explore.ModelOptions["allow"] & {
    /**
     * The views that may read a compaction's roll-up as something else than
     * the events it replaces, each as `View.Compaction`: a view built after
     * the compaction then holds less than one that saw the events, on purpose.
     */
    readonly lossy?: ReadonlyArray<string>;
  };
  /**
   * How far a rule has to be known to hold, for the rules named: a rule in
   * `proved` that is only checked fails the verification.
   */
  readonly require?: Require;
  /**
   * The most sequences run again with a rewrite or a compaction put in.
   * @default 2000
   */
  readonly histories?: number;
  /**
   * A file that keeps each rule as it is written, so that none is taken out
   * or made to say less without it showing: a path from the test file that
   * calls, or a URL. See `AggregateOptions.lock`.
   */
  readonly lock?: URL | string;
}

/** The rules a pass has to do more than check. */
export interface Require {
  /**
   * The rules that have to be proved, each as the report names it:
   * `Account.NeverOverdrawn`. `"all"` is every rule the model and its
   * aggregates declare: a pass then says each holds of every state and every
   * input, and one that is only checked fails. What the model says can happen
   * (`sometimes`) is reached and not proved, and is not counted.
   */
  readonly proved?: ReadonlyArray<string> | "all";
}

/** Each rule that is required to be proved and is not, as a part of the check left undone. */
const required = (
  rules: ReadonlyArray<{
    readonly name: string;
    readonly standing: string;
    readonly kind?: string;
  }>,
  require: Require | undefined,
): ReadonlyArray<string> => {
  const unproved = (rule: { readonly name: string; readonly standing: string }) =>
    rule.standing === "proved" || rule.standing === "broken"
      ? []
      : [
          `${rule.name} is required to be proved, and is ${rule.standing === "checked" ? "only checked" : "not looked at"}`,
        ];
  if (require?.proved === "all")
    return rules.filter((rule) => rule.kind !== "sometimes").flatMap(unproved);
  return (require?.proved ?? []).flatMap((name) => {
    const rule = rules.find((rule) => rule.name === name);
    return !rule
      ? [`${name} is required to be proved, and the model has no rule of that name`]
      : unproved(rule);
  });
};

/** What a lock file holds: each rule of each model or aggregate, as it was written. */
const LockFile = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    rules: Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.Struct({ kind: Schema.String, source: Schema.String })),
    ),
  }),
);

/**
 * Hold the rules as they are written against the ones a lock file keeps, and
 * say each way they fall short: a rule taken out, or one that changed and is
 * not known to say as much as it did. A new rule is added to the file, and a
 * rule that says as much as the one kept replaces it. Under `CI` nothing is
 * written: a rule the file does not have fails instead.
 */
const locking = Effect.fn(function* (options: {
  readonly lock: URL | string;
  /** The files that called, nearest first: a path is taken from the first. */
  readonly from: ReadonlyArray<string>;
  /** The name the rules are kept under: the model's, or the aggregate's. */
  readonly key: string;
  readonly source: URL | string;
  readonly target: unknown;
  readonly aggregates: ReadonlyArray<Aggregate.Any>;
  readonly decisions?: ReadonlyArray<{ readonly decisionName: string; readonly command: unknown }>;
  readonly model?: string;
  readonly reading: Prove.Reading;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const failed = (error: { readonly message: string }) =>
    new VerifyError({ message: error.message });
  const fileOf = (given: URL | string, base: string | undefined) =>
    typeof given === "string"
      ? Effect.succeed(path.resolve(base === undefined ? "." : path.dirname(base), given))
      : path.fromFileUrl(given).pipe(Effect.mapError(failed));
  const file = yield* fileOf(options.lock, options.from[0]);
  const source = yield* fileOf(options.source, undefined);
  const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const kept = exists
    ? yield* fs.readFileString(file).pipe(
        Effect.flatMap(Schema.decodeEffect(LockFile)),
        Effect.mapError(
          (error) => new VerifyError({ message: `${file} is not a lock file: ${error.message}` }),
        ),
      )
    : { version: 1 as const, rules: {} };
  const entries = kept.rules[options.key] ?? {};
  const inspected = yield* Lock.inspect({
    file: source,
    target: options.target,
    aggregates: options.aggregates,
    ...(options.decisions === undefined ? {} : { decisions: options.decisions }),
    ...(options.model === undefined ? {} : { model: options.model }),
    qualified: options.model !== undefined,
    reading: options.reading,
    locked: new Map(Object.entries(entries).map(([name, entry]) => [name, entry.source])),
  }).pipe(Effect.scoped, Effect.mapError(failed));
  const ci = yield* Config.Boolean("CI").pipe(
    Config.withDefault(false),
    Effect.orElseSucceed(() => false),
  );
  // Asked for by whoever runs the test, as a snapshot is rewritten: never under CI.
  const update =
    !ci &&
    (yield* Config.Boolean("UPDATE_VERIFY_LOCK").pipe(
      Config.withDefault(false),
      Effect.orElseSucceed(() => false),
    ));
  const short = path.basename(file);
  /** What falls short of the lock: why the check fails, or with `update`, what was relocked. */
  const fallen: Array<string> = [];
  const reasons: Array<string> = [];
  const next: Record<string, { readonly kind: string; readonly source: string }> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const now = inspected.sources.get(name);
    if (!now) {
      if (!update) next[name] = entry;
      fallen.push(`${name} is locked in ${short}, and is no longer a rule of ${options.key}`);
      continue;
    }
    next[name] = entry;
    if (Lock.normal(now.source) === Lock.normal(entry.source)) continue;
    const compared = inspected.compared.get(name);
    if (compared?._tag === "Kept" || update) next[name] = now;
    if (compared?._tag !== "Kept")
      fallen.push(
        compared?._tag === "Weaker"
          ? `${name} says less than the rule locked in ${short}: ${Symbolic.show(compared.state)} passes it now, and the locked rule refuses it`
          : compared?._tag === "Unknown"
            ? `${name} changed, and is not known to say as much as the rule locked in ${short}: ${compared.reason}`
            : `${name} changed from the rule locked in ${short}: only an invariant of an aggregate is compared with the one it was`,
      );
  }
  if (!update) reasons.push(...fallen);
  const added = [...inspected.sources].filter(([name]) => !(name in entries));
  if (ci)
    reasons.push(
      ...added.map(
        ([name]) =>
          `${name} is not in ${short}: run the test outside CI, and commit the file it writes`,
      ),
    );
  else for (const [name, now] of added) next[name] = now;
  if (reasons.length > 0 && !ci)
    reasons.push(
      `to change a rule on purpose, run the test once with UPDATE_VERIFY_LOCK=1: it locks each rule as it is written, and says which`,
    );
  const relocked = update ? fallen : [];
  // A run that passes prints no report: what was let go is said where it will be seen.
  for (const line of relocked) yield* Effect.logWarning(`${short} relocked: ${line}`);
  const changed =
    added.length > 0 || Object.keys(entries).some((name) => next[name] !== entries[name]);
  if (!ci && (changed || !exists)) {
    const text = yield* Schema.encodeEffect(LockFile)({
      version: 1,
      rules: { ...kept.rules, [options.key]: next },
    }).pipe(Effect.mapError(failed));
    // Written as a formatter would leave it, so the file changes only where a rule did.
    yield* Effect.try({
      try: () => `${JSON.stringify(JSON.parse(text), null, 2)}\n`,
      catch: (cause) => new VerifyError({ message: `${file}: ${String(cause)}` }),
    }).pipe(
      Effect.flatMap((pretty) => fs.writeFileString(file, pretty)),
      Effect.mapError(failed),
    );
  }
  return { reasons, relocked };
});

/** Nothing was held against a lock. */
const UNLOCKED: {
  readonly reasons: ReadonlyArray<string>;
  readonly relocked: ReadonlyArray<string>;
} = { reasons: [], relocked: [] };

/** The verification could not start: a file did not load, or the solver is missing. */
export class VerifyError extends Data.TaggedError("VerifyError")<{ readonly message: string }> {}

/** A rule is broken, a sequence does not run on the real model, or part of the check was not done. */
export class NotVerified extends Data.TaggedError("NotVerified")<{
  readonly message: string;
  readonly report: Report;
}> {}

/** What `replay` fails with: a rule is broken, a sequence does not run on the real model, or part of the check was not done. */
export class ReplayNotVerified extends Data.TaggedError("NotVerified")<{
  readonly message: string;
  readonly report: ReplayReport;
}> {}

/** One rule of the model, and how far it is known to hold. */
export interface ReplayRule {
  /** `Account.NeverOverdrawn`, or `Bank.NoTransferLeftPending`. */
  readonly name: string;
  readonly kind:
    | "invariant"
    | "transition"
    | "model invariant"
    | "relation"
    | "eventually"
    | "sometimes";
  /**
   * `proved`: no state and no input break it. `checked`: no sequence run
   * breaks it. `broken`: `story` breaks it. `unseen`: no sequence reached it.
   * What the model says can happen is `reached`, with the `story` that gets
   * there, or `unreached`.
   */
  readonly standing: "proved" | "checked" | "broken" | "unseen" | "reached" | "unreached";
  /** How many states, steps or sequences it was looked at in. */
  readonly seen: number;
  readonly story: ModelSearch.Story | undefined;
  /**
   * For a rule that is checked and not proved: what the proof fails on. A
   * proof starts from any states the rules allow, so it can fail on states
   * no sequence of commands reaches.
   */
  readonly unproved?: { readonly by: string; readonly verdict: Prove.Verdict } | undefined;
  /**
   * For an aggregate's rule whose proof fails from a state the rules allow:
   * an invariant every command keeps, that makes it proved once written down.
   */
  readonly suggested?: Prove.Suggestion | undefined;
}

/** A sequence the explorer found, run on the real model. */
export interface Run {
  /** What the sequence shows: `Account.WithdrawMoney → MoneyWithdrawn`. */
  readonly of: string;
  readonly story: ModelSearch.Story;
  /** `undefined` when the real model did what the explorer read. */
  readonly failure: string | undefined;
}

/** What is known of one of the model's rewrites or compactions. */
export interface Change {
  /** `ForgetOwner`, `BringForward`, `Statement.BringForward` or `ForgetOwner.BringForward`. */
  readonly name: string;
  /**
   * `compaction`: no instance refuses it, and none is changed by it.
   * `roll-up`: a view built after the compaction holds what one built from
   * the events does. `rewrite`: no instance refuses it and each is left in
   * its rules, or, named with a compaction, it leaves a compacted instance
   * as it leaves one that kept its events.
   */
  readonly kind: "compaction" | "roll-up" | "rewrite";
  /**
   * `proved`: for every state, or every history its commands record.
   * `checked`: in every sequence it was run in. `broken`: `story` with
   * `script` shows it. `unseen`: no sequence left an instance to run it on.
   * `allowed`: a view named in `allow.lossy`, which holds less after the
   * compaction on purpose.
   */
  readonly standing: "proved" | "checked" | "broken" | "unseen" | "allowed";
  /** How many sequences it was run in, on the real model. */
  readonly runs: number;
  readonly broken:
    | {
        readonly story?: ModelSearch.Story | undefined;
        /** The sequence as a story, with the rewrite or the compaction where it was put in. */
        readonly script: string;
        readonly shown: string;
      }
    | undefined;
  /** For one that is not proved: the proof's report, as text. */
  readonly unproved: string | undefined;
}

export interface ReplayReport {
  readonly model: string;
  readonly rules: ReadonlyArray<ReplayRule>;
  /** The model's rewrites and compactions, and how far each is known to be safe. */
  readonly changes: ReadonlyArray<Change>;
  /** How many sequences were run again with a rewrite or a compaction put in. */
  readonly histories: number;
  /** Whether those runs stopped at `histories`, the most asked for, before every place was tried. */
  readonly historiesTruncated: boolean;
  readonly explored: Explore.ModelReport;
  /** The sequences run on the real model: empty without a `story` runner. */
  readonly runs: ReadonlyArray<Run>;
  /** How many of them are the walks of commands picked at random. */
  readonly walked: number;
  /** The sequences a story cannot run: they need an event delivered twice, a step run twice or a late schedule. */
  readonly unrun: number;
  /** Each part of the check that was not done. */
  readonly undone: ReadonlyArray<string>;
  /**
   * With `UPDATE_VERIFY_LOCK=1`: each rule the lock no longer holds the code
   * to, because it was taken out or changed, and was locked again as written.
   */
  readonly relocked: ReadonlyArray<string>;
  /** What the verification takes for granted. */
  readonly assumptions: ReadonlyArray<string>;
}

type Requirements = FileSystem.FileSystem | Path.Path;

/** The files in the call stack that are not this package's, nearest first. */
const callers = (stack: string | undefined, own: string): ReadonlyArray<string> => {
  const files: Array<string> = [];
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const match = /((?:file:\/\/)?\/[^\s():]+\.[cm]?[jt]sx?)(?:\?[^\s():]*)?:\d+:\d+/.exec(line);
    if (!match) continue;
    const file = match[1]!.startsWith("file://") ? decodeURI(match[1]!.slice(7)) : match[1]!;
    if (file.startsWith(own) || file.includes("/node_modules/")) continue;
    if (!files.includes(file)) files.push(file);
  }
  return files;
};

/** The most files read to find the one that declares a model. */
const MAX_FILES = 400;

/**
 * The file that declares the model, among the ones the calling test imports.
 * Each is read as text, never loaded: loading a test file would run it.
 */
const locate = Effect.fn(function* (
  name: string,
  kind: "Model" | "Aggregate",
  from: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const declares = new RegExp(
    `\\b${kind}\\(\\s*["'\`]${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`,
  );
  const seen = new Set(from);
  const pending = [...from];
  while (pending.length > 0 && seen.size <= MAX_FILES) {
    const file = pending.shift()!;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
    if (text === undefined) continue;
    if (declares.test(text)) return file;
    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const base = path.resolve(path.dirname(file), match[1]!);
      const candidates = /\.[cm]?[jt]sx?$/.test(base)
        ? [base]
        : [`${base}.ts`, `${base}.tsx`, path.resolve(base, "index.ts")];
      for (const candidate of candidates)
        if (!seen.has(candidate)) {
          seen.add(candidate);
          pending.push(candidate);
        }
    }
  }
  return yield* new VerifyError({
    message: `no file the test imports declares the ${kind.toLowerCase()} ${name}: pass its file as \`source\``,
  });
});

/**
 * Where the implementations the story's Layer holds were written. A story
 * builds the model with the Layer it was made with, so one run of it, with no
 * steps, says which `toLayer` call provides each policy and saga: the code
 * the sequences are then read from is the code the story runs.
 */
const implementedBy = Effect.fn(function* (story: ReplayOptions["story"]) {
  const made = story as
    | (((...steps: ReadonlyArray<unknown>) => Effect.Effect<void, unknown>) & {
        readonly [Implemented.OfStory]?: () => Implemented.Sites | undefined;
      })
    | undefined;
  const read = made?.[Implemented.OfStory];
  // A story runner of the caller's own making says nothing of its Layer.
  if (made === undefined || read === undefined) return undefined;
  yield* made().pipe(
    Effect.mapError(
      (error) =>
        new VerifyError({
          message: `the story's model did not build: ${error instanceof Error ? error.message : String(error)}`,
        }),
    ),
  );
  return read();
});

const OWN = (() => {
  const url = import.meta.url;
  const file = url.startsWith("file://") ? decodeURI(url.slice(7)) : url;
  return file.slice(0, file.lastIndexOf("/") + 1);
})();

const ASSUMPTIONS = [
  "whole numbers are exact: a number stays within ±2^53, and a bigint has no limit",
  "a duration an input holds is a whole number of milliseconds",
  `a list, a hash set or a hash map an input holds has up to ${Symbolic.MAX_ITEMS} items more than its schema asks for`,
  "an external system answers what its schema allows, and nothing else",
  "middleware lets every caller in: who sends a command is anyone its request context allows",
  "what a projection writes, and what a stream or a query gives, is not checked: only what a projection is given",
];

const count = (n: number): string => n.toLocaleString("en-US");

/** What the commands came to, as lines of a report. */
const reachLines = (reach: Reach): ReadonlyArray<string> => {
  const commands = `${count(reach.depth)} ${reach.depth === 1 ? "command" : "commands"}`;
  const arrow = (one: Outcome) =>
    `${one.aggregate === undefined ? "" : `${one.aggregate}.`}${one.command} ${one.kind === "records" ? "→" : "✗"} ${one.tag}`;
  const got = reach.outcomes.filter((one) => one.steps !== undefined);
  const missed = reach.outcomes.filter((one) => one.steps === undefined);
  const out = [
    "",
    `What the commands come to: ${
      reach.complete
        ? `in every sequence of up to ${commands}`
        : `in the ${count(reach.states)} models looked at, of sequences of up to ${commands}`
    }`,
    `  reached ${got.length} of ${reach.outcomes.length} outcomes`,
  ];
  for (const one of got) out.push(`  ${arrow(one)}`, ...one.steps!.map((step) => `      ${step}`));
  if (missed.length > 0)
    out.push(
      `  not reached${reach.complete ? ` in ${commands}` : ""}: a longer sequence gets there, or the model never gives it`,
      ...missed.map((one) => `    ${arrow(one)}`),
    );
  const states = reach.aggregates.filter((one) => one.steps !== undefined);
  const never = reach.aggregates.filter((one) => one.steps === undefined);
  if (reach.aggregates.length > 0)
    out.push(
      `  states reached: ${states.map((one) => `${one.aggregate}.${one.tag}`).join(", ")}${
        never.length > 0
          ? `; not reached: ${never.map((one) => `${one.aggregate}.${one.tag}`).join(", ")}`
          : ""
      }`,
    );
  if (reach.dead.length > 0)
    out.push(
      `  never accepted: ${reach.dead.join(", ")}: no sequence has ${reach.dead.length === 1 ? "it" : "them"} record an event`,
    );
  return out;
};

const rulesOf = (explored: Explore.ModelReport): ReadonlyArray<ReplayRule> => [
  ...explored.invariants.map((rule): ReplayRule => ({
    name: `${rule.aggregate}.${rule.name}`,
    kind: rule.kind,
    standing: rule.broken
      ? "broken"
      : rule.proved
        ? "proved"
        : rule.states > 0
          ? "checked"
          : "unseen",
    seen: rule.states,
    story: rule.broken,
    unproved: rule.unproved,
    suggested: rule.suggested,
  })),
  ...explored.rules.map((rule): ReplayRule => ({
    name: `${explored.model}.${rule.name}`,
    kind: rule.kind === "relation" ? "relation" : "model invariant",
    standing: rule.broken
      ? "broken"
      : rule.proved
        ? "proved"
        : rule.states > 0
          ? "checked"
          : "unseen",
    seen: rule.states,
    story: rule.broken,
    unproved: rule.unproved,
  })),
  ...explored.eventually.map((rule): ReplayRule => ({
    name: `${explored.model}.${rule.name}`,
    kind: "eventually",
    standing: rule.broken
      ? "broken"
      : rule.proved
        ? "proved"
        : rule.states > 0
          ? "checked"
          : "unseen",
    seen: rule.states,
    story: rule.broken,
  })),
  ...explored.sometimes.map((rule): ReplayRule => ({
    name: `${explored.model}.${rule.name}`,
    kind: "sometimes",
    standing: rule.reached ? "reached" : "unreached",
    seen: rule.states,
    story: rule.reached,
  })),
];

/** Every sequence a report shows, each once, with what it shows. */
const storiesOf = (explored: Explore.ModelReport) => {
  const made: Array<{ readonly of: string; readonly story: ModelSearch.Story }> = [];
  const add = (of: string, story: ModelSearch.Story | undefined) => {
    if (story && story.length > 0) made.push({ of, story });
  };
  for (const rule of explored.invariants) add(`breaks ${rule.aggregate}.${rule.name}`, rule.broken);
  for (const rule of explored.rules) add(`breaks ${explored.model}.${rule.name}`, rule.broken);
  for (const rule of explored.eventually)
    add(`ends without ${explored.model}.${rule.name}`, rule.broken);
  for (const rule of explored.sometimes)
    add(`reaches ${explored.model}.${rule.name}`, rule.reached);
  for (const outcome of explored.outcomes)
    add(
      `${outcome.aggregate === undefined ? "" : `${outcome.aggregate}.`}${outcome.command} ${outcome.kind === "records" ? "→" : "✗"} ${outcome.tag}`,
      outcome.story,
    );
  for (const ending of explored.endings) add(`${ending.saga} ${ending.ending}`, ending.story);
  return made;
};

/** Each walk of a report, as a sequence to run. */
const walksOf = (explored: Explore.ModelReport) =>
  explored.walks.stories.map((story, index) => ({
    of: `walk ${index + 1} of ${explored.walks.stories.length}, seed ${explored.walks.seed}`,
    story,
    walk: true as const,
  }));

const foundIn = (explored: Explore.ModelReport) => {
  const found: ReadonlyArray<{
    readonly of: string;
    readonly story: ModelSearch.Story;
    readonly walk?: true;
  }> = [...storiesOf(explored), ...walksOf(explored)];
  return found;
};

/** One step of a found sequence as the real steps of a `Story`, for the model's own classes. */
const stepOf = (model: Model.Any) => {
  const aggregates = new Map(
    (model.aggregates as ReadonlyArray<Aggregate.Any>).map((cls) => [cls.aggregateName, cls]),
  );
  const ref = (aggregate: string, id: string) =>
    Aggregate.makeRef(aggregates.get(aggregate)!, id as never);
  return (op: Script.Op): ReadonlyArray<unknown> => {
    switch (op._tag) {
      case "Provide":
        return [Story.provide(op.tag as never, op.value as never)];
      case "Clock":
        return [Story.clock(op.at)];
      case "When":
        return [Story.when(op.command as never)];
      case "Rejected":
        return [Story.rejected(op.rejection as never)];
      case "Call":
        return [Story.call(op.asked.op as never, {})];
      case "Answer":
        return [
          op.asked.failed
            ? Story.fail(op.asked.op as never, op.asked.answer as never)
            : Story.succeed(op.asked.op as never, op.asked.answer as never),
        ];
      case "Then":
        return [Story.then(ref(op.aggregate, op.id), ...(op.events as ReadonlyArray<never>))];
      case "Note":
        return [];
    }
  };
};

/** A found sequence as the real steps of a `Story`. */
const stepsOf = (model: Model.Any, story: ModelSearch.Story): ReadonlyArray<unknown> =>
  Script.ops(story).flatMap(stepOf(model));

/**
 * Each of the model's rewrites and compactions, by name, with its proof's
 * report where it is not proved: `undefined` for one that is.
 */
const proofsOf = Effect.fn(function* (
  model: Model.Any,
  source: URL | string,
  reading: Prove.Reading,
) {
  const compactions = model.definitions.compactions ?? [];
  const rewrites = model.definitions.rewrites ?? [];
  const failed = (error: { readonly message: string }) => Effect.succeed(error.message);
  const proofs = new Map<string, string | undefined>();
  for (const compaction of compactions)
    proofs.set(
      compaction.compactionName,
      yield* Prove.compactionReport(compaction, { source, ...reading }).pipe(
        Effect.map((made) =>
          Prove.compactionProved(made) ? undefined : Prove.renderCompaction(made),
        ),
        Effect.catchTag("ProveError", failed),
      ),
    );
  for (const rewrite of rewrites)
    proofs.set(
      rewrite.rewriteName,
      yield* Prove.rewriteReport(rewrite, {
        source,
        ...reading,
        compactions: compactions
          .filter((compaction) => compaction.definition.of === rewrite.definition.of)
          .map((compaction) => ({ compaction, source })),
      }).pipe(
        Effect.map((made) => (Prove.rewriteProved(made) ? undefined : Prove.renderRewrite(made))),
        Effect.catchTag("ProveError", failed),
      ),
    );
  return proofs;
});

/**
 * The model's rewrites and compactions: each proved where the prover can,
 * and run in the sequences that were found and run as stories.
 */
const changesOf = (
  model: Model.Any,
  proofs: ReadonlyMap<string, string | undefined>,
  checked: Histories.Report | undefined,
): ReadonlyArray<Change> => {
  const compactions = model.definitions.compactions ?? [];
  const rewrites = model.definitions.rewrites ?? [];
  const ran = new Map((checked?.rules ?? []).map((rule) => [rule.name, rule]));
  const names = [
    ...compactions.map((c) => ({ name: c.compactionName, kind: "compaction" as const })),
    ...rewrites.map((r) => ({ name: r.rewriteName, kind: "rewrite" as const })),
    ...[...ran.values()].filter((rule) => !proofs.has(rule.name)),
  ];
  return names.map(({ name, kind }): Change => {
    const rule = ran.get(name);
    const proved = proofs.has(name) && proofs.get(name) === undefined;
    return {
      name,
      kind,
      standing: rule?.broken
        ? "broken"
        : rule?.allowed
          ? "allowed"
          : proved
            ? "proved"
            : (rule?.runs ?? 0) > 0
              ? "checked"
              : "unseen",
      runs: rule?.runs ?? 0,
      broken: rule?.broken,
      unproved: proved ? undefined : proofs.get(name),
    };
  });
};

/**
 * Search a model with the search written in TypeScript, and say what it
 * found: see `replay`.
 *
 * **Example:** Printing the report
 * ```typescript
 * const report = yield* Verify.replayed(Bank, { apis: [CustomerApi, SupportApi], story });
 * console.log(Verify.render(report));
 * ```
 */
export const replayed = (
  model: Model.Any,
  options: ReplayOptions,
): Effect.Effect<ReplayReport, VerifyError, Requirements> => {
  // The call stack is read here, while the test that calls is still on it.
  const from = callers(new Error("caller").stack, OWN);
  return Effect.gen(function* () {
    const source = options.source ?? (yield* locate(model.modelName, "Model", from));
    const reading: Prove.Reading = { opaque: options.opaque };
    const implemented = yield* implementedBy(options.story);
    const explored = yield* Explore.report(model, {
      source,
      ...reading,
      apis: options.apis,
      ...(implemented === undefined ? {} : { implemented }),
      ...(options.depth === undefined ? {} : { depth: options.depth }),
      ...(options.budget === undefined ? {} : { budget: options.budget }),
      ...(options.instances === undefined ? {} : { instances: options.instances }),
      ...(options.faults === undefined ? {} : { faults: options.faults }),
      ...(options.workers === undefined ? {} : { workers: options.workers }),
      walks: options.walks ?? { count: 200 },
    }).pipe(Effect.mapError((error) => new VerifyError({ message: error.message })));
    const runs: Array<Run> = [];
    let unrun = 0;
    let walked = 0;
    const story = options.story as
      | ((...steps: ReadonlyArray<unknown>) => Effect.Effect<void, unknown>)
      | undefined;
    if (story) {
      const ran = new Set<string>();
      for (const found of foundIn(explored)) {
        if (Script.redelivers(found.story)) {
          unrun++;
          continue;
        }
        // Two things a report shows are often the same sequence: it is run once.
        const text = Script.script(found.story);
        if (ran.has(text)) continue;
        ran.add(text);
        const result = yield* Effect.suspend(() => story(...stepsOf(model, found.story))).pipe(
          Effect.result,
        );
        if (found.walk) walked++;
        runs.push({
          of: found.of,
          story: found.story,
          failure: Result.isSuccess(result)
            ? undefined
            : String((result.failure as { readonly message?: unknown }).message ?? result.failure),
        });
      }
    }
    const rules = rulesOf(explored);
    const failing = new Set(
      runs.filter((run) => run.failure !== undefined).map((run) => run.story),
    );
    const proofs = yield* proofsOf(model, source, reading);
    const histories =
      story && proofs.size > 0
        ? yield* Histories.check(
            model,
            // Each sequence that runs as a story, and does what the explorer read.
            runs
              .filter((run) => !failing.has(run.story))
              .map((run) => Histories.sequenceOf(run.story)),
            story,
            stepOf(model),
            {
              budget: options.histories ?? 2000,
              lossy: options.allow?.lossy ?? [],
              proved: new Set(
                [...proofs].flatMap(([name, unproved]) => (unproved === undefined ? [name] : [])),
              ),
            },
          )
        : undefined;
    const changes = changesOf(model, proofs, histories);
    const unlocked =
      options.lock === undefined
        ? UNLOCKED
        : yield* locking({
            lock: options.lock,
            from,
            key: model.modelName,
            source,
            target: model,
            aggregates: model.aggregates as ReadonlyArray<Aggregate.Any>,
            decisions: model.decisions,
            model: model.modelName,
            reading,
          });
    const made: ReplayReport = {
      model: model.modelName,
      rules,
      changes,
      histories: histories?.runs ?? 0,
      historiesTruncated: histories?.truncated ?? false,
      explored,
      runs,
      walked,
      unrun,
      undone: [
        ...Explore.undone(explored, options.allow ?? {}),
        ...required(rules, options.require),
        ...unlocked.reasons,
        ...(histories?.uninstantiated ?? [])
          .filter((name) => changes.find((change) => change.name === name)?.standing !== "proved")
          .map(
            (name) =>
              `${name} was never run: no value in a sequence fits its input, and it is not proved`,
          ),
      ],
      relocked: unlocked.relocked,
      // Only a model with a decision takes its commit for granted.
      assumptions: [
        ...ASSUMPTIONS,
        ...(explored.decisions.length > 0 ? [Prove.ATOMIC] : []),
        ...Prove.pure(explored.opaque),
      ],
    };
    return made;
  });
};

/** Whether a report verifies the model: no rule is broken, every run agrees, and nothing was left undone. */
export const verified = (report: Report | ReplayReport): boolean =>
  report.rules.every((rule) => rule.standing !== "broken") &&
  report.undone.length === 0 &&
  (!("explored" in report) ||
    (report.changes.every((change) => change.standing !== "broken") &&
      report.runs.every((run) => run.failure === undefined)));

/**
 * Find sequences of commands with the search written in TypeScript and run
 * each on the real model, or fail with the report: a rule is broken, a
 * sequence found does not run on the real model, or part of the check was
 * not done. `model` verifies a model: this runs what a search finds through
 * the code as it is deployed, in memory, with a `story` runner.
 *
 * **Example:** Running what it finds on the real model
 * ```typescript
 * const story = Story.make(Bank, { layer: BankHandlers, stub: [FraudCheck, Payments] });
 *
 * it.effect("the bank does what was read of it", () =>
 *   Verify.replay(Bank, { apis: [CustomerApi, SupportApi], story }).pipe(
 *     Effect.provide(NodeServices.layer),
 *   ),
 * );
 * ```
 */
export const replay = (
  target: Model.Any,
  options: ReplayOptions,
): Effect.Effect<ReplayReport, VerifyError | ReplayNotVerified, Requirements> =>
  replayed(target, options).pipe(
    Effect.flatMap((made) =>
      verified(made)
        ? Effect.succeed(made)
        : Effect.fail(new ReplayNotVerified({ message: `\n${render(made)}`, report: made })),
    ),
  );

export interface Options extends Omit<Native.Options, "source" | "apis"> {
  /** The Apis callers reach the model through: their commands are the ones a sequence is made of. */
  readonly apis: ReadonlyArray<Api.Any>;
  /**
   * The file the model is declared in. Left out, it is found from the test
   * file that calls: the file it imports, directly or not, that declares the
   * model.
   */
  readonly source?: URL | string;
  /**
   * How far a rule has to be known to hold, for the rules named: a rule in
   * `proved` that is only checked fails the verification.
   */
  readonly require?: Require;
  /**
   * A file that keeps each rule as it is written, so that none is taken out
   * or made to say less without it showing: a path from the test file that
   * calls, or a URL. See `AggregateOptions.lock`.
   */
  readonly lock?: URL | string;
  /**
   * Send the real model each sequence the engine reports, in memory, and
   * call the rule on what its instances then hold. Each rule then says
   * whether the code did the same. Something the model says can happen that
   * the code does not reach when sent the same fails the verification. A
   * rule the engine breaks that the code keeps is said under the rule: the
   * engine takes what reacts to one event in every order, and a run in
   * memory in the order it is declared. `layer` is what the model's policies, sagas and the
   * rest are built with.
   *
   * **Example:** Holding what is found against the code
   * ```typescript
   * yield* Verify.model(Bank, { apis: [CustomerApi], real: { layer: BankHandlers } });
   * ```
   */
  readonly real?: {
    /** Built on the model's own aggregates, which the run provides. */
    readonly layer?: Layer.Any;
    /**
     * Runs of the real model with commands picked at random from what the
     * engine sent, landing wherever a platform lets them: before, between
     * and after what reacts. A rule a run breaks that the engine did not
     * break fails the verification. 40 runs of up to 6 commands, unless said
     * otherwise: the same `seed` picks the same runs, and `{ count: 0 }` runs
     * none.
     */
    readonly walks?: { readonly count?: number; readonly length?: number; readonly seed?: number };
    /**
     * Runs of the real model with each rewrite and each compaction put in, at
     * every place a caller could have run one: a compaction is refused nowhere
     * and changes no instance, a view built after one holds what it does built
     * from the events, and a rewrite leaves every instance in its rules. 12
     * sequences of up to 3 commands, and at most 400 runs, unless said
     * otherwise: `{ count: 0 }` runs none.
     */
    readonly histories?: {
      readonly count?: number;
      readonly length?: number;
      readonly seed?: number;
      readonly budget?: number;
    };
  };
}

/**
 * How a sequence the engine reports ends when the real model is sent the
 * same: the rule `Broken` or `Held`, what can happen `Reached` or
 * `Unreached`, or `NotSent` where a step is one a run in memory is not
 * driven to, such as time passing or a delivery made twice.
 */
export type Sent = Confirm.Sent;

/**
 * Send the real model a sequence the engine reports: see `Options.real`.
 *
 * @internal
 */
export const send = Confirm.send;

/**
 * Run the real model at random with what the engine sent: see `Options.real`.
 *
 * @internal
 */
export const walk = Confirm.walks;

/**
 * A step of a trace as a person reads it: a bigint and what the library makes, which a
 * step writes as the request does so that it can be sent again, as JavaScript writes them.
 */
const shownStep = (step: string): string =>
  step
    .replace(/\{"\$bigint":"(-?\d+)"\}/g, "$1n")
    .replace(
      /\{"\$library":\["(\w+)","(\w+)"\],"args":\[([^[\]{}]*)\]\}/g,
      (_, module, member, args) => `${module}.${member}(${String(args).split(",").join(", ")})`,
    )
    .replace(/\{"\$library":\["(\w+)","(\w+)"\]\}/g, "$1.$2");

/**
 * Make each call of a handler the engine wrote down again of the code itself: see
 * `Report.handlers`.
 *
 * @internal
 */
export const handlers = Handlers.check;

/** One rule of the model, and how far it is known to hold. */
export interface Rule {
  /** `Account.NeverOverdrawn`, or `Bank.NoTransferLeftPending`. */
  readonly name: string;
  readonly kind: Native.Rule["kind"];
  /**
   * `proved`: no state and no input break it. `checked`: it held in every
   * model the search reached. `broken`: `trace` breaks it. What the model
   * says can happen is `reached`, by `trace`, or `unreached`. `skipped`: the
   * engine asked did not look at it.
   */
  readonly standing: Native.Rule["standing"];
  /**
   * What the proof takes for granted, where it stands `proved`: see
   * `Native.Rule.given`. With `Options.strict` no such rule is proved.
   */
  readonly given?: Native.Rule["given"];
  /** The commands that break it or reach it, and what reacted to each. */
  readonly trace: ReadonlyArray<string>;
  /** Why it is not proved, where it stands `checked`: see `Native.Rule.unproved`. */
  readonly unproved?: string;
  /**
   * The same as data, and for a `sometimes` rule that is not reached too: a
   * stable `reason`, the state and the input a proof failed from, whether a
   * search reached that state, and each thing that would change it under
   * `fixes`. See {@link Why}.
   */
  readonly why?: Why;
  /**
   * For a rule proved only with rules nobody declared: each one the proof
   * needs, as source to declare under the aggregate's `invariants`. Declared,
   * the rule is proved with nothing inferred. See {@link Suggested}.
   */
  readonly inferred?: ReadonlyArray<Suggested>;
  /**
   * With `Options.real`, how `trace` ended on the real model: `confirmed`
   * where the code does what the engine says, `differs` where it does not,
   * and `not sent` where the sequence has a step a run in memory is not
   * driven to. `why` says which.
   */
  readonly real?: { readonly outcome: "confirmed" | "differs" | "not sent"; readonly why?: string };
}

/** Why a rule is not proved or not reached, as data: see `Rule.why`. */
export type Why = Native.Why;

/** A rule nobody declared that a proof needs, as source: see `Rule.inferred`. */
export type Suggested = Native.Suggested;

/** One thing that would change how a rule stands: see `Why.fixes`. */
export type Fix = Native.Fix;

/** Code the engine did not run: see `Report.notRun`. */
export type NotRun = Native.NotRun;

/** What is known of one of the model's rewrites or compactions, by the rules of its aggregate. */
export interface Kept {
  /** `ForgetOwner`, or `BringForward`. */
  readonly name: string;
  readonly kind: "rewrite" | "compaction";
  /** The aggregate it changes the instances of. */
  readonly of: string;
  /**
   * `proved`: every rule of its aggregate is proved, and a rule is proved
   * only where everything that writes an instance keeps it, this too.
   * `checked`: it was run in the search on every instance, and nothing it
   * ran in broke a rule. `broken`: `breaks` are the rules a sequence that
   * ends on it breaks. `not run`: `rewrites: false` was asked for.
   */
  readonly standing: "proved" | "checked" | "broken" | "not run";
  /** The rules a sequence that runs it breaks. */
  readonly breaks: ReadonlyArray<string>;
  /** The rules of its aggregate that are not proved, where it stands `checked`. */
  readonly unproved: ReadonlyArray<string>;
}

/** Something a command can come to, and the shortest sequence found that gets there. */
export interface Outcome {
  /** The aggregate that handles the command: `undefined` for one a decision implements. */
  readonly aggregate: string | undefined;
  readonly command: string;
  readonly kind: "records" | "rejects";
  readonly tag: string;
  /** The steps of the sequence: `undefined` where none that was run gets there. */
  readonly steps: ReadonlyArray<string> | undefined;
}

/** What `Options.reach` found: see `Report.reached`. */
export interface Reach {
  /** The most commands in a sequence. */
  readonly depth: number;
  /** The models the sequences reached, each counted once. */
  readonly states: number;
  /** Every sequence of up to `depth` commands was run. */
  readonly complete: boolean;
  /** Each event a command says it records and each rejection it says it gives, and any other it gave. */
  readonly outcomes: ReadonlyArray<Outcome>;
  /** Each state an aggregate's schema names, and how an instance comes to be in it. */
  readonly aggregates: ReadonlyArray<{
    readonly aggregate: string;
    readonly tag: string;
    readonly steps: ReadonlyArray<string> | undefined;
  }>;
  /** The commands no sequence had accepted: none recorded an event. */
  readonly dead: ReadonlyArray<string>;
}

/** What the engine reached, read against what the model declares. */
const reachOf = (model: Model.Any, found: NonNullable<Native.Report["reach"]>): Reach => {
  const key = (one: Omit<Native.Reached, "trace">) =>
    `${one.by ?? ""} ${one.command} ${one.kind} ${one.tag}`;
  const reached = new Map(found.reached.map((one) => [key(one), one.trace]));
  // What the model declares comes first, in the order it does: then what it gave besides.
  const all = [...Native.declared(model), ...found.reached];
  const each = all.filter((one, at) => all.findIndex((other) => key(other) === key(one)) === at);
  const outcomes = each.flatMap((one): ReadonlyArray<Outcome> =>
    one.kind === "state"
      ? []
      : [
          {
            aggregate: one.by ?? undefined,
            command: one.command,
            kind: one.kind,
            tag: one.tag,
            steps: reached.get(key(one)),
          },
        ],
  );
  const commands = [...new Set(outcomes.map((one) => one.command))];
  return {
    depth: found.depth,
    states: found.states,
    complete: found.complete,
    outcomes,
    aggregates: each.flatMap((one) =>
      one.kind === "state" && one.by !== null
        ? [{ aggregate: one.by, tag: one.tag, steps: reached.get(key(one)) }]
        : [],
    ),
    dead: commands.filter(
      (command) =>
        !outcomes.some(
          (one) => one.command === command && one.kind === "records" && one.steps !== undefined,
        ),
    ),
  };
};

export interface Report {
  readonly model: string;
  readonly rules: ReadonlyArray<Rule>;
  /**
   * With `Options.reach`: what the commands come to in every sequence of up
   * to its `depth`. An outcome with no `steps` was reached by none: it needs
   * a longer sequence, or the model can never give it. This is told, and
   * does not fail a verification.
   */
  readonly reached?: Reach;
  /** Each rewrite and compaction of the model, and whether it keeps the rules of its aggregate. */
  readonly changes: ReadonlyArray<Kept>;
  /**
   * The engine's reading of the model's code, held to the code: each call of a
   * `decide` and of a rule the search made is made again of the real function,
   * in this process. `same` came to the same, `differs` did not, which is a
   * fault of the engine and fails the check, and `left` are the kinds of call
   * the code cannot be made of alone, each with why.
   */
  readonly handlers: {
    readonly same: number;
    readonly differs: ReadonlyArray<string>;
    readonly left: ReadonlyArray<string>;
  };
  /**
   * With `Options.real`: what runs of the real model at random found. `sent`
   * is the commands sent in all, and `broke` each rule a run broke, with the
   * commands sent up to there and how the engine says the rule stands.
   */
  readonly walked?: {
    readonly runs: number;
    readonly sent: number;
    readonly broke: ReadonlyArray<{
      readonly rule: string;
      readonly standing: Rule["standing"] | "unknown";
      readonly commands: ReadonlyArray<string>;
    }>;
    /** Runs that did not end as a run should, and why. */
    readonly failures: ReadonlyArray<string>;
  };
  /**
   * With `Options.real`, for a model with rewrites or compactions: what runs
   * of the real model with each put in found. `broke` is each thing a run
   * showed false, with the sequence as a story and what it showed.
   */
  readonly histories?: {
    readonly runs: number;
    /** Whether the runs stopped at the budget before every place was tried. */
    readonly truncated: boolean;
    readonly held: ReadonlyArray<{
      readonly name: string;
      readonly kind: string;
      readonly runs: number;
    }>;
    readonly broke: ReadonlyArray<{
      readonly name: string;
      readonly kind: string;
      readonly script: string;
      readonly shown: string;
    }>;
  };
  /** What the engine searched, for the rules no proof settled. */
  readonly search: Omit<
    Native.Report,
    "rules" | "unread" | "notRun" | "left" | "tried" | "assumed" | "questions" | "refuted"
  >;
  /** Code the engine did not run: the report says nothing of it. */
  readonly unread: ReadonlyArray<string>;
  /** The same as data: each with its file and line, and what to write instead where known. */
  readonly notRun: ReadonlyArray<NotRun>;
  /** Each part of the check that was not done. */
  readonly undone: ReadonlyArray<string>;
  /**
   * With `UPDATE_VERIFY_LOCK=1`: each rule the lock no longer holds the code
   * to, because it was taken out or changed, and was locked again as written.
   */
  readonly relocked: ReadonlyArray<string>;
  /** What the verification takes for granted. */
  readonly assumptions: ReadonlyArray<string>;
}

/**
 * Why a `sometimes` rule is not reached: what the search sent, how far it
 * went, and what to change. Where the search reached every model its values
 * make, sending more of the same reaches nothing new.
 */
const unreached = (
  search: Pick<Native.Report, "states" | "complete" | "depth">,
  tried: Native.Report["tried"],
): Why => {
  const complete = search.complete && search.depth === "any";
  return {
    reason: "unreached",
    searched: {
      states: search.states,
      complete,
      ...(search.depth === "any" ? {} : { depth: search.depth }),
    },
    ...(tried === undefined ? {} : { sent: tried.commands }),
    fixes: complete
      ? [{ fix: "search", option: "values" }]
      : search.depth === "any"
        ? [
            { fix: "search", option: "limit" },
            { fix: "search", option: "values" },
          ]
        : [
            { fix: "search", option: "depth" },
            { fix: "search", option: "values" },
          ],
  };
};

/**
 * Each rewrite and compaction of a model, by what the rules say of its
 * aggregate. Nothing is run for this: the engine runs each on every instance
 * in its search, and asks of each in its proofs, and this reads off what
 * that came to.
 */
const keptBy = (
  model: Model.Any,
  rules: ReadonlyArray<Rule>,
  ran: boolean,
): ReadonlyArray<Kept> => {
  const writers = [
    ...(model.definitions.rewrites ?? []).map((rewrite) => ({
      name: rewrite.rewriteName,
      kind: "rewrite" as const,
      of: rewrite.definition.of.aggregateName,
      // What a trace writes where it is run.
      ran: (step: string) => step.trim().startsWith(`⟲ ${rewrite.rewriteName} `),
    })),
    ...(model.definitions.compactions ?? []).map((compaction) => ({
      name: compaction.compactionName,
      kind: "compaction" as const,
      of: compaction.definition.of.aggregateName,
      ran: (step: string) => step.trim().startsWith("⟲ rolled up "),
    })),
  ];
  return writers.map(({ name, kind, of, ran: by }): Kept => {
    const own = rules.filter(
      (rule) =>
        (rule.kind === "aggregate" || rule.kind === "transition") && rule.name.startsWith(`${of}.`),
    );
    const breaks = rules
      .filter((rule) => rule.standing === "broken" && rule.trace.some(by))
      .map((rule) => rule.name);
    const unproved = own.filter((rule) => rule.standing !== "proved").map((rule) => rule.name);
    return {
      name,
      kind,
      of,
      standing: !ran
        ? "not run"
        : breaks.length > 0
          ? "broken"
          : own.length > 0 && unproved.length === 0
            ? "proved"
            : "checked",
      breaks,
      unproved: breaks.length > 0 || !ran ? [] : unproved,
    };
  });
};

/**
 * Verify a model, and say for each of its rules how far it is known to hold.
 *
 * **Example:** Printing the report
 * ```typescript
 * const report = yield* Verify.report(Bank, { apis: [CustomerApi, SupportApi] });
 * console.log(Verify.render(report));
 * ```
 */
export const report = (
  model: Model.Any,
  options: Options,
): Effect.Effect<Report, VerifyError, Requirements> => {
  // The call stack is read here, while the test that calls is still on it.
  const from = callers(new Error("caller").stack, OWN);
  return Effect.gen(function* () {
    const { apis, require, lock, real, source: given, ...engine } = options;
    const source = given ?? (yield* locate(model.modelName, "Model", from));
    const {
      rules: found,
      unread,
      notRun,
      left,
      tried,
      assumed,
      refuted,
      reach,
      samples,
      questions: _questions,
      ...search
    } = yield* Native.check(model, {
      samples: 4,
      ...engine,
      source,
      apis,
    }).pipe(Effect.mapError((error) => new VerifyError({ message: error.reason })));
    // The one request context a step is sent as, where the model reads one.
    const contexts = (options.contexts ?? []).map((one) => (Array.isArray(one) ? one[0] : one));
    const sent = Effect.fn(function* (rule: Native.Rule) {
      if (real === undefined || (rule.standing !== "broken" && rule.standing !== "reached"))
        return undefined;
      const wanted = rule.standing === "broken" ? "Broken" : "Reached";
      const run = (apart: boolean, through: boolean, answer: number) =>
        Confirm.send(model, rule, rule.trace ?? [], {
          layer: real.layer,
          context: contexts.length === 1 ? contexts[0] : undefined,
          externals: (options.externals ?? []) as never,
          tried,
          answer,
          apart,
          through,
          times: Native.timesOf(options),
        });
      // A sequence does not say what an external system answered: each answer the engine
      // tried is given in turn, as many as the system with the most has.
      const answers = Math.max(
        1,
        ...Object.values(tried?.externals ?? {}).flatMap((ops) =>
          Object.values(ops).map((one) => one.success.length + one.errors.length),
        ),
      );
      // What the engine found is that some way of running the model does this, so each
      // way a platform can run the sequence is tried until one does: a reaction whole or
      // with each command it sends a turn of its own, and one step of what reacts or all.
      let ended = yield* run(false, false, 0);
      for (let at = 1; at < answers * 4; at++) {
        if (ended._tag === wanted || ended._tag === "NotSent") break;
        ended = yield* run(at % 2 === 1, Math.floor(at / 2) % 2 === 1, Math.floor(at / 4));
      }
      return ended._tag === wanted
        ? ({ outcome: "confirmed" } as const)
        : ended._tag === "NotSent"
          ? ({ outcome: "not sent", why: ended.why } as const)
          : ({
              outcome: "differs",
              why:
                rule.standing === "broken"
                  ? "the real model keeps the rule when it is sent the same, in the one order a run in memory takes what reacts at once"
                  : "the real model does not reach it when it is sent the same",
            } as const);
    });
    const rules: Array<Rule> = [];
    for (const rule of found) {
      const ended = yield* sent(rule);
      rules.push({
        name: nativeName(model.modelName, rule),
        kind: rule.kind,
        standing: rule.standing,
        ...(rule.given === undefined ? {} : { given: rule.given }),
        trace: rule.trace ?? [],
        ...(rule.unproved === undefined ? {} : { unproved: rule.unproved }),
        ...(rule.why !== undefined
          ? { why: rule.why }
          : rule.standing === "unreached"
            ? { why: unreached(search, tried) }
            : {}),
        ...(rule.inferred === undefined ? {} : { inferred: rule.inferred }),
        ...(ended === undefined ? {} : { real: ended }),
      });
    }
    const unlocked =
      lock === undefined
        ? UNLOCKED
        : yield* locking({
            lock,
            from,
            key: model.modelName,
            source,
            target: model,
            aggregates: model.aggregates as ReadonlyArray<Aggregate.Any>,
            decisions: model.decisions,
            model: model.modelName,
            reading: {},
          });
    const changes = keptBy(model, rules, options.rewrites !== false);
    // Each call of a handler the search made, made again of the code itself.
    const held = Handlers.check(model, (samples ?? []) as ReadonlyArray<Handlers.Sample>);
    // The real model, run at random with what the engine sent.
    const asked = real?.walks ?? {};
    const walked =
      real === undefined || tried === undefined || (asked.count ?? 40) === 0
        ? undefined
        : yield* Confirm.walks(model, tried, {
            walks: asked.count ?? 40,
            length: asked.length ?? 6,
            seed: asked.seed ?? 1,
            layer: real.layer,
            contexts: contexts.map((context) => [context.name, context] as const),
            externals: (options.externals ?? []) as never,
          });
    // Each rewrite and each compaction, put into real runs.
    const writers =
      (model.definitions.rewrites ?? []).length + (model.definitions.compactions ?? []).length;
    const into = real?.histories ?? {};
    const put =
      // Told that no operator runs one by itself, none is put in by itself here either.
      real === undefined ||
      tried === undefined ||
      writers === 0 ||
      options.rewrites === false ||
      (into.count ?? 12) === 0
        ? undefined
        : yield* Confirm.rewritten(model, tried, {
            count: into.count ?? 12,
            length: into.length ?? 3,
            seed: into.seed ?? 1,
            budget: into.budget ?? 400,
            layer: real.layer,
            contexts: contexts.map((context) => [context.name, context] as const),
            externals: (options.externals ?? []) as never,
          });
    // A rule of the real model is named as the engine names it.
    const named = new Map(found.map((rule, at) => [rule.name, rules[at]!]));
    const broke = [...(walked?.broken ?? [])].map(([name, commands]) => ({
      rule: named.get(name)?.name ?? name,
      standing: named.get(name)?.standing ?? ("unknown" as const),
      commands,
    }));
    return {
      model: model.modelName,
      rules,
      changes,
      handlers: held,
      ...(reach === undefined ? {} : { reached: reachOf(model, reach) }),
      ...(walked === undefined
        ? {}
        : {
            walked: {
              runs: asked.count ?? 40,
              sent: walked.sent,
              broke,
              failures: walked.failures,
            },
          }),
      ...(put === undefined
        ? {}
        : {
            histories: {
              runs: put.runs,
              truncated: put.truncated,
              held: put.rules
                .filter((rule) => rule.broken === undefined)
                .map((rule) => ({ name: rule.name, kind: rule.kind, runs: rule.runs })),
              broke: put.rules.flatMap((rule) =>
                rule.broken === undefined
                  ? []
                  : [
                      {
                        name: rule.name,
                        kind: rule.kind,
                        script: rule.broken.script,
                        shown: rule.broken.shown,
                      },
                    ],
              ),
            },
          }),
      search,
      unread: unread ?? [],
      notRun: notRun ?? [],
      undone: [
        ...rules.flatMap((rule) =>
          rule.standing === "unreached"
            ? [
                `${rule.name} is not reached: the model says it can happen, and nothing the search sent makes it`,
              ]
            : rule.standing === "skipped"
              ? [`${rule.name} was not looked at: the engine does not run it, and says why above`]
              : [],
        ),
        // Code the engine did not run is code nothing was said of: a pass would say more
        // than was checked.
        ...(unread ?? []).map((what) => `not run: ${what}`),
        // A proof a search broke: the rule stands broken, and the proof was the engine's fault.
        ...(refuted ?? []),
        // What the model says can happen has to happen in the code too. A rule the engine
        // breaks fails the verification as it is, whatever the code does when sent the same.
        ...rules.flatMap((rule) =>
          rule.standing === "reached" && rule.real?.outcome === "differs"
            ? [
                `${rule.name}: the engine reaches it, and ${rule.real.why}: it is not shown to happen in the code`,
              ]
            : [],
        ),
        // Nothing was put into a real run: the model did not run one to its end.
        ...(put?.unrun === undefined
          ? []
          : [
              `no rewrite or compaction was put into the real model, which ran no sequence to its end: ${put.unrun}`,
            ]),
        // A rewrite or a compaction that a real run shows does not do what it promises.
        ...(put?.rules ?? []).flatMap((rule) =>
          rule.broken === undefined
            ? []
            : [`${rule.name}, a ${rule.kind}, on the real model: ${rule.broken.shown}`],
        ),
        // A run of the real model broke a rule the engine did not: the engine says more
        // than the code keeps, whether it proved the rule or searched and found nothing.
        ...broke.flatMap((one) =>
          one.standing === "broken"
            ? []
            : [
                `${one.rule}: a run of the real model breaks it, by ${one.commands.join(" ; ")}, and the engine says ${one.standing === "unknown" ? "nothing of it" : one.standing}${one.standing === "proved" ? ": the proof is wrong, and that is a fault of the engine to report" : ""}`,
              ],
        ),
        // The engine made something else of a handler than the code does: nothing it says
        // of the model stands on that reading.
        ...held.differs.map(
          (one) =>
            `the engine does not read the code as it runs, which is a fault of the engine to report: ${one}`,
        ),
        ...required(rules, require),
        ...unlocked.reasons,
      ],
      relocked: unlocked.relocked,
      assumptions: [
        // A whole number is shown to be exact, or each proof of it says it is taken so.
        options.exact === true
          ? "a number is exact: nothing is rounded, and none is too big to hold"
          : "what is added up across instances is exact: no total is too big to hold",
        // Where a proof leans on that for a whole number, and what would take one past it.
        ...(assumed ?? []),
        "an external system answers what its schema allows, and nothing else",
        "middleware lets every caller in: who sends a command is anyone its request context allows",
        "what a projection writes, and what a stream or a query gives, is not checked: only what a projection is given",
        ...(options.rewrites === false
          ? ["no operator runs a rewrite or a compaction by itself"]
          : []),
        ...(left ?? []),
      ],
    };
  });
};

/**
 * Verify a model, or fail with the report: a rule is broken, or part of the
 * check was not done.
 *
 * Each rule is proved where it can be: of every state and every input, with
 * no values to name. A search then looks only for what no proof settled, a
 * sequence of commands that breaks a rule or reaches what the model says can
 * happen, with values the engine makes from the schemas and the handlers.
 *
 * **Example:** In a test
 * ```typescript
 * it.effect("the bank keeps its promises", () =>
 *   Verify.model(Bank, {
 *     apis: [CustomerApi, SupportApi],
 *     externals: [FraudCheck, Payments],
 *     contexts: [CurrentActor],
 *   }).pipe(Effect.provide(NodeServices.layer)),
 * );
 * ```
 */
export const model = (
  target: Model.Any,
  options: Options,
): Effect.Effect<Report, VerifyError | NotVerified, Requirements> =>
  report(target, options).pipe(
    Effect.flatMap((made) =>
      verified(made)
        ? Effect.succeed(made)
        : Effect.fail(new NotVerified({ message: `\n${render(made)}`, report: made })),
    ),
  );

/** What one instance recorded: its aggregate's name, its id, and its events as stored, oldest first. */
export type RecordedInstance = Recorded.Instance;

/** One place what was recorded is not what the model says can be. */
export type RecordedBreak = Recorded.Break;

/** What {@link recordedReport} found of what was recorded. */
export type RecordedReport = Recorded.Report;

/** What was recorded is not what the model says can be. */
export class NotRecorded extends Data.TaggedError("NotVerified")<{
  readonly message: string;
  readonly report: RecordedReport;
}> {}

/**
 * Hold the model to what a platform recorded, and say each place they part.
 *
 * `Verify.model` says what the model's code can do. This says whether what
 * was stored is something that code could have recorded: each instance's
 * events are folded through the model's own `evolve`, and the rules are held
 * to the state each command left.
 *
 * **Example:** Printing what was found
 * ```typescript
 * const report = yield* Verify.recordedReport(Bank, { instances });
 * console.log(Verify.renderRecorded(report));
 * ```
 */
export const recordedReport = (
  model: Model.Any,
  options: { readonly instances: ReadonlyArray<RecordedInstance> },
): Effect.Effect<RecordedReport> => Recorded.check(model, options.instances);

/**
 * Hold the model to what a platform recorded: an event the model does not
 * declare or no longer reads, a state its schema does not allow, and a rule
 * that does not hold of what an instance recorded each fail it.
 *
 * **Example:** Checking a day's events against the model
 * ```typescript
 * // Each instance's events as the platform stored them, oldest first.
 * const instances = [{ aggregate: "Account", id: "acct-1", events }];
 * yield* Verify.recorded(Bank, { instances });
 * ```
 */
export const recorded = (
  model: Model.Any,
  options: { readonly instances: ReadonlyArray<RecordedInstance> },
): Effect.Effect<RecordedReport, NotRecorded> =>
  recordedReport(model, options).pipe(
    Effect.flatMap((made) =>
      made.breaks.length === 0
        ? Effect.succeed(made)
        : Effect.fail(new NotRecorded({ message: `\n${Recorded.render(made)}`, report: made })),
    ),
  );

/** What was asked for is not something the platform keeps events of. */
export class NotStored extends Data.TaggedError("NotStored")<{
  readonly message: string;
}> {}

/**
 * Read what the platform a model runs on stored of the instances named, as
 * {@link recorded} takes it: each instance's events, oldest first. It runs
 * where the model is built, on any platform, and asks each aggregate's own
 * store.
 *
 * **Example:** Checking the accounts a platform holds
 * ```typescript
 * const instances = yield* Verify.stored({ Account: ["acct-1", "acct-2"] });
 * yield* Verify.recorded(Bank, { instances });
 * ```
 */
export const stored = Effect.fn(function* (ids: Readonly<Record<string, ReadonlyArray<string>>>) {
  const internals = yield* Internals;
  const instances: Array<RecordedInstance> = [];
  for (const [aggregate, each] of Object.entries(ids)) {
    const store = internals.aggregates.get(aggregate);
    if (store === undefined)
      return yield* new NotStored({
        message: `${aggregate} is not an aggregate of the model: it has ${[...internals.aggregates.keys()].join(", ")}`,
      });
    const events = store.events;
    if (events === undefined)
      return yield* new NotStored({
        message: `${aggregate} is stored by a platform that does not give an instance's events back`,
      });
    for (const id of each) instances.push({ aggregate, id, events: yield* events(id) });
  }
  return instances;
});

/** What {@link recordedReport} found, as text. */
export const renderRecorded = Recorded.render;

/** `held = 3, id = "a"`: each field a solver named, as it is written in a program. */
const fieldsText = (fields: Readonly<Record<string, unknown>> | undefined): string =>
  Object.entries(fields ?? {})
    .map(([name, value]) => `${name} = ${JSON.stringify(value)}`)
    .join(", ");

/** `Spend, where it records Spent`. */
const stepText = (example: Native.Example): string =>
  `${example.by ?? "a step"}${example.way === undefined ? "" : `, where it ${example.way}`}`;

/** What a rule proved with rules nobody declared says: each one, as source to declare. */
const inferredLines = (inferred: ReadonlyArray<Suggested>): ReadonlyArray<string> =>
  inferred.flatMap((one) => {
    const without =
      one.without === undefined
        ? []
        : [
            `        without it, ${stepText(one.without)}, breaks the rule from ${[
              fieldsText(one.without.state),
              one.without.input === undefined ? "" : `by ${fieldsText(one.without.input)}`,
            ]
              .filter((part) => part !== "")
              .join(", ")}`,
          ];
    if (one.from === "solver")
      return one.rule === undefined
        ? [
            "      ▸ solver found  something it rests on, which could not be written out as a rule",
            ...without,
            `        the proof needs the solver each time: declare a rule of ${one.aggregate} that rules that state out to pin it`,
          ]
        : [
            `      ▸ solver found  ${one.rule}`,
            "        this is the solver's wording, and another solver may word it otherwise: refine it",
            ...without,
            `        declare it under ${one.aggregate}'s invariants, or a simpler rule that implies it, to pin the proof`,
          ];
    return one.rule === undefined
      ? [
          `      ▸ inferred  ${one.name ?? "a rule"}, which could not be written out`,
          ...without,
          `        declare a rule of ${one.aggregate} that rules that state out to pin the proof`,
        ]
      : [
          `      ▸ inferred  ${one.name === undefined ? "" : `${one.name}: `}${one.rule}`,
          ...without,
          `        declare it under ${one.aggregate}'s invariants to pin the proof`,
        ];
  });

/** The most commands a rule that is not reached lists as tried. */
const SENT = 8;

/** How a rule left checked is headed, by why it is not proved. */
const REASONS: Readonly<Record<Why["reason"], string>> = {
  "not-inductive": "one step does not keep it",
  "schema-not-kept": "a step is not shown to leave a state the schema allows",
  "starts-false": "it does not hold of where an instance starts",
  "not-followed": "a proof cannot follow some of the code",
  "order-matters": "it goes by which of two instances' events comes first",
  "not-run": "the engine could not run it",
  broken: "a sequence of commands breaks it",
  "unbounded-whole-number": "a whole number has no most",
  "solver-gave-up": "the solver gave no answer",
  unreached: "nothing the search sent makes it",
};

/** Where something is, after what is said of it: ` (Shop.model.ts:12)`. */
const placeText = (at: Native.At | undefined): string =>
  at === undefined ? "" : ` (${at.file}:${at.line})`;

/**
 * What to change where the last thing to happen is not a command a caller sent, by what the
 * engine marks its step with: a reaction, a view catching up, an order, or time passing.
 */
const reactText = (step: string, rule: string): string => {
  if (step === "") return `start the model where ${rule} holds, or say it only of what has begun`;
  // What an operator runs is written as a command is, with nothing before it.
  if (!/^[↳⇄⟳⏲⏱]/.test(step))
    return `have ${step.split(" ")[0]} leave what ${rule} reads as it is, or put right what it changes`;
  const named = step.replace(/^\S+\s*/, "").replace(/( reads |, | hears of | catches up).*$/, "");
  if (step.includes("handling its event again"))
    return `${named} can be given one event twice: have what it sends the second time be refused, or come to the same`;
  if (step.includes("again") || step.includes("which stops before"))
    return `${named} can run a step twice, as it does after a crash: have the step come to the same the second time`;
  if (step.startsWith("⇄"))
    return `${named} can be given two instances' events in either order: fold each into a field or a key of its own`;
  if (step.startsWith("⟳") || step.includes(" reads "))
    return `what ${named} says can be out of date when it is read: decide from the aggregate's own state, in \`decide\``;
  if (step.startsWith("⏲"))
    return `${rule} is false once time passes: record what ends it, or have it read when`;
  if (step.startsWith("⏱"))
    return `${named} was scheduled, and lands after other commands: have \`decide\` refuse it where it no longer applies`;
  return `see what each step above did, ${named} last: have the aggregate a reaction sends to refuse in \`decide\` what would leave that`;
};

/** The most of what a rule was given that is printed: all of it is in `why.after`. */
const GIVEN = 6;

/** What a rule was false of, and the last step that left it so. */
const brokenLines = (why: Why, rule: string): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const after = Object.entries(why.after ?? {});
  if (why.by !== undefined || why.state !== undefined) {
    out.push(
      `      ▸ ${why.by ?? "the last step"}${why.way === undefined ? "" : `, where it ${why.way},`} left${why.id === undefined ? "" : ` ${why.id}`}  ${fieldsText(why.after)}`,
      `        it was  ${fieldsText(why.state)}`,
    );
  } else if (after.length > 0) {
    out.push("      ▸ which leaves");
    for (const [name, held] of after.slice(0, GIVEN))
      out.push(`          ${name}: ${shownStep(JSON.stringify(held))}`);
    if (after.length > GIVEN) out.push(`          and ${count(after.length - GIVEN)} more`);
  }
  if (why.rule !== undefined)
    out.push(
      `        ${rule} is false of that${placeText(why.rule)}${
        why.rule.code === undefined || why.rule.code === "" ? "" : `: ${why.rule.code}`
      }`,
    );
  return out;
};

/** One thing to do about a rule, as a line that names it: it is read on its own. */
const fixText = (fix: Fix, why: Why, rule: string): string => {
  switch (fix.fix) {
    case "declare":
      return fix.rule !== undefined
        ? `declare ${fix.name === undefined ? "" : `${fix.name}: `}${fix.rule} under ${fix.aggregate}'s invariants`
        : `declare a rule of ${fix.aggregate} that rules that state out`;
    case "bound":
      return `give ${fix.command} a most for ${fix.field}: Schema.Int.check(${fix.check})`;
    case "rewrite":
      return (
        fix.instead ??
        `work it out where the event is recorded, and keep it in a field of the state ${rule} reads`
      );
    case "search":
      return fix.option === "depth"
        ? why.reason === "unreached"
          ? "search further: raise `depth`, or leave it out"
          : why.searched?.complete === true
            ? "the search reached every model its values make, and it held in each: name more values with `values` to search wider, or declare what carries it of the aggregates it reads"
            : "search further to see whether it breaks: raise `depth` or `limit`, or leave `depth` out"
        : fix.option === "limit"
          ? "search further: raise `limit`"
          : `name the values that make it with \`values\`, or a schema's \`examples\`: or the model can never get there, and ${rule} is wrong`;
    case "initial":
      return `start an instance of ${fix.aggregate} in a state ${rule} holds of, or say it only of the states it is meant for`;
    case "solver":
      return `install z3, or say ${rule} more simply: or accept that it stays checked`;
    case "refuse":
      return `have ${fix.by} refuse ${fix.command} in \`decide\` where it would leave that${placeText(fix.at)}, or have what it records leave another state`;
    case "react":
      return reactText(fix.step, rule);
    case "relax":
      return `if the business allows this, ${rule} says too much: change it${placeText(fix.at)}`;
    case "settle":
      return "nothing is left to react or to land: have a policy or a saga do what is missing, or schedule it";
    case "try":
      return `send ${fix.command}${fix.input === undefined ? "" : ` with ${fieldsText(fix.input)}`} from that state in a test: it breaks ${rule}, or the code does something there that the proof does not follow`;
  }
};

/** What each field held in the search: `at was 0, 1, 2, 3`. */
const seenText = (seen: NonNullable<Why["seen"]>): string =>
  Object.entries(seen)
    .map(
      ([field, held]) =>
        `${field} was ${held.values.map((value) => JSON.stringify(value)).join(", ")}${
          held.more === true ? `, and more, from ${held.least} to ${held.most}` : ""
        }`,
    )
    .join("; ");

/** Why a rule is not proved or not reached, and what would change that. */
const whyLines = (rule: string, why: Why, unproved: string | undefined): ReadonlyArray<string> => {
  const out: Array<string> = [];
  if (why.reason === "broken") out.push(...brokenLines(why, rule));
  else if (why.reason === "not-inductive" || why.reason === "schema-not-kept") {
    const from = [
      fieldsText(why.state),
      `by ${why.by ?? "a step"}${why.input === undefined ? "" : ` with ${fieldsText(why.input)}`}`,
    ]
      .filter((part) => part !== "")
      .join(", ");
    out.push(`      ▸ fails from  ${from}${why.way === undefined ? "" : `, where it ${why.way}`}`);
    const searched = why.searched;
    if (why.reached === true)
      out.push(
        `        that state is reached${
          (why.reachedBy ?? []).length === 0
            ? ": it is where an instance starts"
            : `, by ${(why.reachedBy ?? []).join(" ; ")}`
        }`,
      );
    else if (why.reached === false && searched !== undefined)
      out.push(
        `        that state is not reached: the search reached every model its values make (${count(searched.states)}), and it is none of them`,
      );
    else if (searched !== undefined)
      out.push(
        `        not known to be reached: the search stopped ${
          searched.depth === undefined
            ? "at the most it holds"
            : `${count(searched.depth)} commands deep`
        }, at ${count(searched.states)} models`,
      );
    else if (why.state !== undefined)
      out.push("        the rules proved allow that state: it need not be one that is reached");
    if (why.seen !== undefined && Object.keys(why.seen).length > 0)
      out.push(`        in the search, ${seenText(why.seen)}`);
    const tried = why.tried ?? [];
    const said = (kept: boolean) =>
      tried
        .filter((one) => one.kept === kept)
        .map((one) => one.rule ?? one.name)
        .join(", ");
    if (why.reached !== true && tried.some((one) => one.kept))
      out.push(`        no inferred rule rules it out: these hold, and allow it: ${said(true)}`);
  } else if (why.reason === "unreached") {
    const searched = why.searched;
    if (searched !== undefined)
      out.push(
        searched.complete
          ? `      the search reached every model its values make (${count(searched.states)}), and none makes it`
          : `      the search stopped ${
              searched.depth === undefined
                ? "at the most it holds"
                : `${count(searched.depth)} commands deep`
            }, at ${count(searched.states)} models`,
      );
    // A model with many commands says the first few: all of them are in `why.sent`.
    const sent = why.sent ?? [];
    if (sent.length > SENT)
      out.push(`      tried ${count(sent.length)} commands, of which the first ${count(SENT)}:`);
    for (const command of sent.slice(0, SENT))
      out.push(
        `      tried ${command.name}${
          Object.keys(command.fields).length === 0
            ? ""
            : ` with ${Object.entries(command.fields)
                .map(
                  ([field, values]) =>
                    `${field} = ${values.map((value) => JSON.stringify(value)).join(" | ")}`,
                )
                .join(", ")}`
        }`,
      );
  } else if (unproved !== undefined) {
    out.push(...unproved.split("\n").map((line) => `      ${line}`));
  }
  const fixes = why.fixes
    // With every model reached and the state among none of them, there is nothing further to search.
    // And one that is reached is a thing to try, not to search further for.
    .filter((fix) => !(fix.fix === "search" && fix.option === "depth" && why.reached !== undefined))
    .map((fix) => fixText(fix, why, rule));
  if (fixes.length > 0)
    out.push(
      `        ${
        why.reason === "unreached"
          ? "to reach it"
          : why.reason === "broken"
            ? "to fix it"
            : why.reason === "not-run"
              ? "to run it"
              : "to prove it"
      }: ${fixes[0]}`,
      ...fixes.slice(1).map((fix) => `        or: ${fix}`),
    );
  return out;
};

/** A model's report as text. */
const renderModel = (report: Report): string => {
  const out: Array<string> = [
    `${report.model}: ${count(report.rules.length)} ${report.rules.length === 1 ? "rule" : "rules"}`,
    "",
  ];
  // The line that stops one rule's proof often stops all of its aggregate's: it is said once.
  const stops = new Map<string, string>();
  for (const rule of report.rules) {
    const mark =
      rule.standing === "broken"
        ? "✗"
        : rule.standing === "unreached" || rule.standing === "skipped"
          ? "–"
          : "✓";
    const inferred = rule.inferred ?? [];
    const said =
      rule.standing === "proved"
        ? inferred.length === 0
          ? "proved, of every state and every input"
          : inferred.every((one) => one.from === "solver")
            ? "proved, resting on a rule the solver found"
            : `proved, assuming ${count(inferred.length)} inferred ${inferred.length === 1 ? "rule" : "rules"}`
        : rule.standing === "checked"
          ? rule.why === undefined
            ? "checked: it held in every model the search reached"
            : `checked, not proved: ${REASONS[rule.why.reason]}`
          : rule.standing === "broken"
            ? "broken by"
            : rule.standing === "reached"
              ? "reached by"
              : rule.standing === "unreached"
                ? "not reached"
                : rule.why === undefined
                  ? "not looked at by this engine"
                  : `not checked: ${REASONS[rule.why.reason]}`;
    out.push(
      `  ${mark} ${rule.name}: ${said}${rule.given === undefined ? "" : ", while whole numbers stay below 2^53"}`,
    );
    if (rule.standing === "broken" || rule.standing === "reached")
      out.push(
        ...(rule.standing === "broken" && rule.trace.length === 0
          ? ["      nothing: it is false before any command is sent"]
          : rule.trace.map((step) => `      ${shownStep(step)}`)),
      );
    if (rule.real !== undefined)
      out.push(
        rule.real.outcome === "confirmed"
          ? "      the real model does the same when it is sent this"
          : rule.real.outcome === "differs"
            ? `      ${rule.real.why}`
            : `      not sent to the real model: ${rule.real.why}`,
      );
    if (rule.standing === "broken" && rule.why !== undefined)
      out.push(...whyLines(rule.name, rule.why, undefined));
    // A rule proved with rules nobody declared names them, as source to declare.
    if (rule.standing === "proved") out.push(...inferredLines(inferred));
    // A rule searched for and not broken says why no proof was had of it, and one the
    // model says can happen that was not reached says what was tried.
    if (
      rule.standing === "checked" ||
      rule.standing === "unreached" ||
      rule.standing === "skipped"
    ) {
      const at = rule.why?.reason === "not-followed" ? rule.why.at : undefined;
      const stop = at === undefined ? undefined : `${at.file}:${at.line} ${at.code ?? ""}`;
      const first = stop === undefined ? undefined : stops.get(stop);
      if (stop !== undefined && first === undefined) stops.set(stop, rule.name);
      if (first !== undefined)
        out.push(`      the same code stops it as ${first}: change that first${placeText(at)}`);
      else if (rule.why !== undefined) out.push(...whyLines(rule.name, rule.why, rule.unproved));
      else if (rule.unproved !== undefined)
        out.push(...rule.unproved.split("\n").map((line) => `      ${line}`));
    }
  }
  if (report.reached !== undefined) out.push(...reachLines(report.reached));
  if (report.changes.length > 0) {
    out.push("", "What changes what was recorded");
    for (const change of report.changes) {
      const mark = change.standing === "broken" ? "✗" : change.standing === "not run" ? "–" : "✓";
      const said =
        change.standing === "proved"
          ? `keeps every rule of ${change.of}, whatever an instance recorded`
          : change.standing === "checked"
            ? `checked: run on every ${change.of} the search reached, and no rule broke${
                change.unproved.length > 0
                  ? `. Not proved, as ${change.unproved.join(", ")} ${change.unproved.length === 1 ? "is" : "are"} not`
                  : ""
              }`
            : change.standing === "broken"
              ? `breaks ${change.breaks.join(", ")}: see the commands above`
              : "not run: `rewrites: false` was asked for";
      out.push(`  ${mark} ${change.name}, a ${change.kind} of ${change.of}: ${said}`);
    }
  }
  if (report.histories !== undefined) {
    const { runs, truncated, broke } = report.histories;
    out.push(
      "",
      `Put each rewrite and compaction into the real model, ${count(runs)} runs${truncated ? ", and stopped at the most it runs" : ""}: ${
        broke.length === 0 ? "each did what it promises" : `${count(broke.length)} did not`
      }`,
    );
    for (const one of broke) {
      out.push(`  ✗ ${one.name}: ${one.shown}`);
      out.push(...one.script.split("\n").map((line) => `      ${line}`));
    }
  }
  if (report.walked !== undefined) {
    const { runs, sent, broke, failures } = report.walked;
    const beyond = broke.filter((one) => one.standing !== "broken");
    out.push(
      "",
      `Ran the real model ${count(runs)} times at random, ${count(sent)} commands in all: ${
        beyond.length === 0
          ? "no run broke a rule the engine did not"
          : `${count(beyond.length)} ${beyond.length === 1 ? "rule" : "rules"} broke that the engine did not break`
      }`,
    );
    for (const failure of failures) out.push(`  - a run did not end as one should: ${failure}`);
  }
  const search = report.search;
  out.push(
    "",
    search.states === 0
      ? "Nothing was searched for: every rule is proved"
      : `Searched for the rest: every order of ${
          search.depth === "any" ? "any number of" : `up to ${count(search.depth)}`
        } commands and what reacts to them, ${count(search.states)} models${
          search.complete ? "" : ", and it stopped at the most it holds"
        }, in ${(search.millis / 1000).toFixed(1)}s`,
  );
  if (report.handlers.same + report.handlers.differs.length > 0)
    out.push(
      "",
      `Held the engine's reading to the code: ${count(report.handlers.same)} calls of its handlers and rules made again of the code itself${
        report.handlers.differs.length === 0
          ? ", each the same"
          : `, and ${count(report.handlers.differs.length)} came to something else`
      }`,
    );
  if (report.unread.length > 0)
    out.push(
      "",
      "It did not run",
      ...report.unread.flatMap((what, at) => {
        const instead = report.notRun[at]?.instead;
        const one = report.notRun[at];
        const kind =
          one?.kind === "throws"
            ? "your code throws there too, so fix it"
            : one?.kind === "left-out"
              ? "to have it looked at"
              : "instead";
        return [`  - ${what}`, ...(instead === undefined ? [] : [`      ${kind}: ${instead}`])];
      }),
    );
  // What did not run is listed above, with what to do about each.
  const ran = report.undone.filter((reason) => !reason.startsWith("not run: "));
  const unran = report.undone.length - ran.length;
  if (report.undone.length > 0)
    out.push(
      "",
      "Not done",
      ...ran.map((reason) => `  ✗ ${reason}`),
      ...(unran === 0
        ? []
        : [
            `  ✗ ${count(unran)} ${unran === 1 ? "piece" : "pieces"} of code did not run: see above`,
          ]),
    );
  const relocked = relockedLines(report.relocked);
  if (relocked.length > 0) out.push("", ...relocked);
  out.push("", "Assumed", ...report.assumptions.map((assumption) => `  - ${assumption}`));
  return out.join("\n");
};

export interface AggregateOptions extends Prove.Reading {
  /**
   * The file the aggregate is declared in. Left out, it is found from the
   * test file that calls.
   */
  readonly source?: URL | string;
  /**
   * The most commands in a sequence.
   * @default 3
   */
  readonly depth?: number;
  /**
   * The most sequences to run before stopping.
   * @default 100000
   */
  readonly budget?: number;
  /** What a pass may leave undone. */
  readonly allow?: Explore.Options["allow"];
  /**
   * How far a rule has to be known to hold, for the rules named: a rule in
   * `proved` that is only checked fails the verification.
   */
  readonly require?: Require;
  /**
   * A file that keeps each rule as it is written: a path from the test file
   * that calls, or a URL. The first run writes it, and it is committed with
   * the code. From then on a rule that is in the file and no longer in the
   * code fails the verification, and so does one that changed, unless it is
   * an invariant of an aggregate that still refuses every state it refused.
   * A new rule is added to the file, and one made to say more replaces the
   * one kept. To change a rule on purpose, run the test once with
   * `UPDATE_VERIFY_LOCK=1`: every rule is locked as it is written, and the
   * report's `relocked` says which ones no longer say what they did.
   */
  readonly lock?: URL | string;
}

/** Why a rule no sequence breaks is not proved. */
export interface Unproved {
  readonly command: string;
  readonly verdict: Prove.Verdict;
}

export interface AggregateReport {
  readonly aggregate: string;
  /** Its invariants and transitions, and how far each is known to hold. */
  readonly rules: ReadonlyArray<
    Omit<ReplayRule, "story" | "unproved"> & {
      /**
       * For a rule that is checked and not proved: the command the proof
       * fails on. A proof starts from any state the rules allow, so it can
       * fail on a state no sequence of commands reaches.
       */
      readonly unproved: Unproved | undefined;
      /**
       * Where the proof fails from a state the rules allow: an invariant
       * every command keeps, that makes the rule proved once written down.
       */
      readonly suggested: Prove.Suggestion | undefined;
    }
  >;
  readonly proof: Prove.Report;
  readonly explored: Explore.Report;
  /** Each part of the check that was not done. */
  readonly undone: ReadonlyArray<string>;
  /** With `UPDATE_VERIFY_LOCK=1`: each rule that was locked again as written, as for a model. */
  readonly relocked: ReadonlyArray<string>;
}

/** An aggregate's rule is broken, or part of the check was not done. */
export class AggregateNotVerified extends Data.TaggedError("NotVerified")<{
  readonly message: string;
  readonly report: AggregateReport;
}> {}

/** A rule as the native engine names it: the model's own behind the model's name. */
const nativeName = (model: string, rule: Native.Rule): string =>
  rule.kind === "aggregate" || rule.kind === "transition" ? rule.name : `${model}.${rule.name}`;

const relockedLines = (relocked: ReadonlyArray<string>): ReadonlyArray<string> =>
  relocked.length === 0
    ? []
    : ["Relocked with UPDATE_VERIFY_LOCK=1", ...relocked.map((line) => `  ! ${line}`), ""];

const renderAggregate = (report: AggregateReport): string => {
  const out: Array<string> = [
    `${report.aggregate}: ${report.rules.length} rules, ${report.proof.commands.length} commands`,
    "",
  ];
  const proved = report.rules.filter((rule) => rule.standing === "proved");
  if (proved.length > 0)
    out.push(
      "Proved: for every state and every input, after any number of commands",
      ...proved.map((rule) => `  ✓ ${rule.name}`),
      "",
    );
  const checked = report.rules.filter((rule) => rule.standing === "checked");
  if (checked.length > 0)
    out.push(
      `Checked: in every sequence of up to ${report.explored.depth} commands on a new instance`,
      ...checked.flatMap((rule) => {
        const why = rule.unproved;
        if (!why) return [`  ✓ ${rule.name}`];
        const verdict = why.verdict;
        return [
          `  ✓ ${rule.name}`,
          ...(verdict._tag === "Violated"
            ? [
                `      not proved: ${Symbolic.show(verdict.counterexample.command)} breaks it from ${Symbolic.show(verdict.counterexample.state)}, a state the rules allow`,
                ...(rule.suggested
                  ? [
                      "      No sequence that was run reaches that state, and none can.",
                      ...Prove.suggestion(rule.suggested, "      "),
                    ]
                  : [
                      "      No sequence that was run reaches that state. If none can, say so in an invariant, and this one is proved.",
                    ]),
              ]
            : [
                `      not proved for ${why.command}: ${verdict._tag === "Proved" ? "" : "reason" in verdict ? verdict.reason : ""}`,
              ]),
        ];
      }),
      "",
    );
  const broken = report.rules.filter((rule) => rule.standing === "broken");
  if (broken.length > 0) out.push(...broken.map((rule) => `✗ ${rule.name} breaks`), "");
  out.push(Prove.agreed(report.proof.agreement), "");
  if (report.undone.length > 0)
    out.push("Not done", ...report.undone.map((reason) => `  ✗ ${reason}`), "");
  out.push(...relockedLines(report.relocked));
  if (report.proof.unkept.length > 0)
    out.push(
      "Schema checks not proved kept",
      ...report.proof.unkept.map((line) => `  - ${line}`),
      "",
    );
  if (broken.length > 0 || report.undone.length > 0)
    out.push(Prove.render(report.proof), "", Explore.render(report.explored));
  return out.join("\n");
};

/**
 * Verify one aggregate: prove each invariant and transition for every state
 * and every input, and search every sequence of a few commands for one that
 * breaks a rule the solver could not decide. It fails with the report when a
 * rule is broken or part of the check was not done.
 *
 * **Example:** In a test
 * ```typescript
 * it.effect("an account keeps its rules", () =>
 *   Verify.aggregate(Account).pipe(Effect.provide(NodeServices.layer)),
 * );
 * ```
 *
 * **Example:** With a function the prover should not read
 * ```typescript
 * it.effect("a ticket keeps its rules", () =>
 *   Verify.aggregate(Ticket, { opaque: [priceOf] }).pipe(Effect.provide(NodeServices.layer)),
 * );
 * ```
 */
export const aggregate = (
  target: Aggregate.Any,
  options: AggregateOptions = {},
): Effect.Effect<AggregateReport, VerifyError | AggregateNotVerified, Requirements> => {
  // The call stack is read here, while the test that calls is still on it.
  const from = callers(new Error("caller").stack, OWN);
  return Effect.gen(function* () {
    const source = options.source ?? (yield* locate(target.aggregateName, "Aggregate", from));
    const failed = (error: { readonly message: string }) =>
      new VerifyError({ message: error.message });
    const reading: Prove.Reading = { opaque: options.opaque };
    const proof = yield* Prove.report(target, { source, ...reading }).pipe(Effect.mapError(failed));
    const unlocked =
      options.lock === undefined
        ? UNLOCKED
        : yield* locking({
            lock: options.lock,
            from,
            key: target.aggregateName,
            source,
            target,
            aggregates: [target],
            reading,
          });
    const explored = yield* Explore.report(target, {
      source,
      ...reading,
      ...(options.depth === undefined ? {} : { depth: options.depth }),
      ...(options.budget === undefined ? {} : { budget: options.budget }),
    }).pipe(Effect.mapError(failed));
    const rules: AggregateReport["rules"] = explored.invariants.map((rule) => {
      const proved = [...proof.invariants, ...proof.transitions].find(
        (proved) => proved.name === rule.name,
      );
      const verdicts = proved?.commands;
      const failing = verdicts?.find((command) => command.verdict._tag !== "Proved");
      return {
        name: rule.name,
        kind: rule.kind,
        standing: rule.broken
          ? "broken"
          : rule.proved
            ? "proved"
            : rule.states > 0
              ? "checked"
              : "unseen",
        seen: rule.states,
        unproved:
          rule.broken || rule.proved || !failing
            ? undefined
            : { command: failing.command, verdict: failing.verdict },
        suggested: rule.broken || rule.proved ? undefined : proved?.suggested,
      };
    });
    const made: AggregateReport = {
      aggregate: target.aggregateName,
      rules,
      proof,
      explored,
      undone: [
        ...Explore.undone(explored, options.allow ?? {}),
        ...required(rules, options.require),
        ...proof.agreement.differs,
        ...unlocked.reasons,
      ],
      relocked: unlocked.relocked,
    };
    return made.rules.some((rule) => rule.standing === "broken") || made.undone.length > 0
      ? yield* new AggregateNotVerified({ message: `\n${renderAggregate(made)}`, report: made })
      : made;
  });
};

const indent = (text: string, by: string): ReadonlyArray<string> =>
  text.split("\n").map((line) => `${by}${line}`);

/** A report as text: what is proved, what is checked, what is broken and what is assumed. */
export const render = (report: Report | ReplayReport | AggregateReport): string => {
  if ("aggregate" in report) return renderAggregate(report);
  if (!("explored" in report)) return renderModel(report);
  const explored = report.explored;
  const some = (n: number, one: string, many: string) =>
    n === 0 ? [] : [`${n} ${n === 1 ? one : many}`];
  const parts = [
    ...some(explored.outcomes.length, "outcome", "outcomes"),
    ...some(explored.decisions.length, "decision", "decisions"),
    ...some(explored.followed.length + explored.idle.length, "policy", "policies"),
    ...some(explored.sagas.length + explored.unstarted.length, "saga", "sagas"),
    ...some(explored.views.length, "view", "views"),
    ...some(explored.projections.length, "projection", "projections"),
    ...some(explored.systems.length, "external system", "external systems"),
  ];
  const out: Array<string> = [`${report.model}: ${parts.join(", ")}`, ""];
  const named = (rules: ReadonlyArray<ReplayRule>) =>
    rules.map(
      (rule) =>
        // A rule about the end holds there, and not after each command.
        `  ✓ ${rule.name}${rule.kind === "eventually" ? "  in the end, once nothing is left to come due" : ""}`,
    );

  const proved = report.rules.filter((rule) => rule.standing === "proved");
  if (proved.length > 0)
    out.push(
      "Proved: for every state and every input, after any number of commands",
      ...named(proved),
      "",
    );

  const faults = [
    ...(explored.faults.redeliver ? ["each event delivered twice"] : []),
    ...(explored.faults.reorder ? ["each reaction also run behind the others that wait"] : []),
    ...(explored.faults.rerun && explored.sagas.length + explored.unstarted.length > 0
      ? ["each step of a saga run twice"]
      : []),
    ...(explored.systems.length > 0
      ? [`every answer ${explored.systems.join(" and ")} can give`]
      : []),
  ];
  const checked = report.rules.filter((rule) => rule.standing === "checked");
  if (checked.length > 0)
    out.push(
      `Checked: in every sequence of ${Explore.reachOf(explored)} through ${explored.apis.join(", ")}${
        faults.length > 0 ? `, with ${faults.join(", ")}` : ""
      }`,
      `${count(explored.sequences)} sequences, ${count(explored.states)} states${
        explored.merged > 0
          ? `, ${count(explored.merged)} not run further: each left the model as an earlier one did`
          : ""
      }`,
      ...checked.flatMap((rule) => {
        if (rule.kind === "eventually")
          return [
            `  ✓ ${rule.name}  holds at the end of the ${count(rule.seen)} sequences that ran their course`,
          ];
        const why = rule.unproved;
        if (!why) return [`  ✓ ${rule.name}`];
        const verdict = why.verdict;
        const own = rule.kind === "invariant" || rule.kind === "transition";
        return [
          `  ✓ ${rule.name}`,
          ...(verdict._tag === "Violated"
            ? [
                verdict.counterexample.command === undefined
                  ? `      not proved: it does not hold of ${Symbolic.show(verdict.counterexample.state)}, in a model with nothing in it`
                  : `      not proved: ${Symbolic.show(verdict.counterexample.command)} breaks it from ${Symbolic.show(verdict.counterexample.state)}, ${own ? "a state" : "states"} the rules allow`,
                ...(rule.suggested
                  ? [
                      "      No sequence that was run reaches that state, and none can.",
                      ...Prove.suggestion(rule.suggested, "      "),
                    ]
                  : [
                      own
                        ? "      No sequence that was run reaches that state. If none can, say so in an invariant, and this one is proved."
                        : "      No sequence that was run reaches those states. If none can, say so in another relation or an invariant, and this one is proved.",
                    ]),
              ]
            : [`      not proved for ${why.by}: ${"reason" in verdict ? verdict.reason : ""}`]),
        ];
      }),
      "",
    );

  const reached = report.rules.filter((rule) => rule.standing === "reached");
  if (reached.length > 0)
    out.push(
      "Reached: a sequence of commands gets there",
      ...reached.flatMap((rule) =>
        !rule.story || rule.story.length === 0
          ? [`  ✓ ${rule.name}  in a model with nothing in it`]
          : [`  ✓ ${rule.name}`, Explore.describe(rule.story, "      ")],
      ),
      "",
    );

  const broken = report.rules.filter((rule) => rule.standing === "broken");
  if (explored.walks.count > 0)
    out.push(
      `Sampled: ${count(explored.walks.count)} longer sequences, of up to ${explored.walks.longest} commands picked at random (seed ${explored.walks.seed})`,
      ...(broken.length === 0 ? ["  ✓ none breaks a rule"] : []),
      "",
    );

  for (const rule of broken) {
    out.push(
      rule.kind === "eventually"
        ? `✗ ${rule.name} does not hold in the end`
        : `✗ ${rule.name} breaks`,
    );
    if (!rule.story || rule.story.length === 0) {
      out.push("    on a new instance", "");
      continue;
    }
    out.push(Explore.describe(rule.story, "    "), "");
    if (Script.redelivers(rule.story))
      out.push(
        "    It needs an event delivered twice, a step run twice, a schedule that runs late or a command that lands before the last one was reacted to: a platform does each, and a story does not.",
        "",
      );
    else
      out.push(
        "    As a story, to keep as a test:",
        "",
        ...indent(Script.script(rule.story), "    "),
        "",
      );
  }

  const unseen = report.rules.filter((rule) => rule.standing === "unseen");
  if (unseen.length > 0)
    out.push(
      "Not looked at: no sequence reached it",
      ...unseen.map((rule) => `  ? ${rule.name}`),
      "",
    );

  if (report.runs.length > 0) {
    const failed = report.runs.filter((run) => run.failure !== undefined);
    out.push(
      `Run on the real model: ${count(report.runs.length - report.walked)} sequences the explorer found${
        report.walked > 0 ? ` and ${count(report.walked)} walks of commands picked at random` : ""
      }, as stories${
        report.unrun > 0
          ? ` (${count(report.unrun)} more need an event delivered twice, a step run twice, a schedule that runs late or a command that lands before the last one was reacted to, which a story does not do)`
          : ""
      }`,
      failed.length === 0
        ? "  ✓ the model does what the explorer read in each"
        : `  ✗ the model does something else in ${count(failed.length)}`,
    );
    for (const run of failed)
      out.push(
        "",
        `  ✗ ${run.of}`,
        ...indent(Script.script(run.story), "      "),
        ...indent(run.failure!.trim(), "      "),
      );
    out.push("");
  }

  if (report.changes.length > 0) {
    const says = (change: Change): string => {
      const [first, second] = change.name.split(".");
      return change.kind === "compaction"
        ? "no instance refuses its roll-up, and none is changed by it"
        : change.kind === "roll-up"
          ? `${first}, built after ${second}, holds what it does built from the events`
          : second === undefined
            ? "no instance refuses it, and each is left in its rules"
            : `${first} leaves an instance ${second} compacted as it leaves one that kept its events`;
    };
    out.push(
      `Rewrites and compactions${
        report.histories > 0
          ? `: each put into the sequences that run as stories, before each command and at the end (${count(report.histories)} runs${
              report.historiesTruncated ? ", which is where they were told to stop" : ""
            })`
          : ""
      }`,
    );
    for (const change of report.changes) {
      if (change.standing === "broken") continue;
      out.push(
        `  ${change.standing === "unseen" ? "?" : "✓"} ${change.name}  ${
          change.standing === "proved"
            ? change.kind === "compaction"
              ? "proved: folded from nothing, its roll-up gives back every state the rules allow"
              : "proved: it keeps every invariant, whatever history the commands record"
            : change.standing === "checked"
              ? `${says(change)}, in ${count(change.runs)} runs`
              : change.standing === "allowed"
                ? "allowed to hold less after the compaction than it does built from the events"
                : "not looked at: no sequence left an instance to run it on"
        }`,
      );
    }
    out.push("");
    for (const change of report.changes) {
      if (change.standing !== "broken" || !change.broken) continue;
      out.push(
        `✗ ${change.name}: ${says(change)}, and here it is not so`,
        ...indent(change.broken.shown, "    "),
        "",
        "    As a story, to keep as a test:",
        "",
        ...indent(change.broken.script, "    "),
        "",
      );
    }
  }

  if (report.undone.length > 0)
    out.push("Not done", ...report.undone.map((reason) => `  ✗ ${reason}`), "");
  out.push(...relockedLines(report.relocked));

  if (explored.disagreements.length > 0)
    out.push(
      "The real code does something else than was read",
      ...explored.disagreements.map((reason) => `  ✗ ${reason}`),
      "",
    );
  else if (explored.agreement.compared > 0)
    out.push(Prove.agreed({ ...explored.agreement, differs: [] }), "");

  if (explored.repeated.length > 0)
    out.push(
      "Called again when an event is delivered again: each has to be safe to repeat",
      ...explored.repeated.map((call) => `  ${call}`),
      "",
    );

  if (explored.unkept.length > 0)
    out.push("Schema checks not proved kept", ...explored.unkept.map((line) => `  - ${line}`), "");

  if (explored.aside.length > 0)
    out.push(
      "Left out, and no rule depends on it",
      ...explored.aside.map((left) => `  - ${left.kind} ${left.name}: ${left.reason}`),
      "",
    );

  out.push("Assumed", ...report.assumptions.map((assumption) => `  - ${assumption}`));
  return out.join("\n");
};
