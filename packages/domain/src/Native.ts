import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * Checks a model with the native engine in `crates/symbolic`.
 *
 * TypeScript does one thing: it says what only the loaded model knows, and
 * starts the engine with it. Which commands callers can send comes from the
 * Apis, and the values worth trying for each field from the schemas. The
 * engine reads the code from the model's file itself, runs it, and gives one
 * report back. Nothing passes between the two while it runs.
 */
import * as Arbitrary from "effect/Arbitrary";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import type * as Api from "./Api.ts";
import { replacer } from "./internal/Wire.ts";
import type * as Model from "./Model.ts";

/** The values a search tries for the fields of the commands it sends. */
/**
 * The values a search is run with, in place of the ones the engine makes.
 * Left out, the engine makes them: see `Options.scope`.
 */
export interface Scope {
  /**
   * The ids a caller addresses: every field that is a text is one of these.
   * @default ["a", "b"]
   */
  readonly ids?: ReadonlyArray<string>;
  /**
   * The whole numbers tried for a field that is a number, where its schema
   * allows them: one a schema refuses is left out.
   * @default [0, 1, 2]
   */
  readonly numbers?: ReadonlyArray<number>;
  /**
   * The values tried for a field of this name, on any command, in place of
   * the ones above. Every field multiplies the commands a caller can send, so
   * a field that names a transfer needs one id where an account needs two.
   */
  readonly fields?: Readonly<Record<string, ReadonlyArray<unknown>>>;
  /**
   * The times a command can be handled at, each a duration after the first,
   * in order. A sequence starts at the first, and moves on to each in turn at
   * any point: between two commands, or between two things a reaction does.
   * A model that never reads the time is searched at one.
   * @default ["0 millis", "1 day"]
   */
  readonly times?: ReadonlyArray<Duration.Input>;
}

/** A request context, as its class. */
export interface Context {
  readonly name: string;
  readonly schema: { readonly ast: unknown };
}

export interface Options {
  /** The file the model is declared in. */
  readonly source: URL | string;
  /** The Apis callers reach the model through. */
  readonly apis: ReadonlyArray<Api.Any>;
  /**
   * The most commands callers send in a sequence. Left out, the search looks
   * only for what no proof settled: it goes on until every rule is proved or
   * broken and everything the model says can happen was reached, or until no
   * sequence leaves a model that was not reached before, or `limit`. `"any"`
   * goes on that far whatever is proved.
   */
  readonly depth?: number | "any";
  /**
   * The values to search with, in place of the ones the engine makes.
   *
   * Left out, the engine makes them. A proof needs none: it holds of every
   * value. A search runs commands that are known whole, so each field is
   * given a few values: every literal its schema names, both truths, the
   * least a number can be and each side of what a handler holds it against,
   * and for a text that names an instance, two ids and the ids reactions
   * make of them. A schema's `examples` are tried in place of all that.
   */
  readonly scope?: Scope;
  /**
   * The values tried for a field of this name, on any command or rewrite,
   * in place of the ones the engine makes for it. The rest are still made.
   *
   * **Example:** One transfer
   * ```typescript
   * values: { transferId: ["t"] }
   * ```
   */
  readonly values?: Readonly<Record<string, ReadonlyArray<unknown>>>;
  /**
   * The times a command can be handled at, each a duration after the first,
   * in order: see `Scope.times`.
   * @default ["0 millis", "1 day"]
   */
  readonly times?: ReadonlyArray<Duration.Input>;
  /**
   * The request contexts the model's handlers read, each as its class. A
   * proof takes one as any value its schema allows. A search sends each
   * command as one caller of each kind the schema names, or as each value
   * given after the class.
   *
   * **Example:** One customer and one agent
   * ```typescript
   * contexts: [[CurrentActor, { _tag: "Customer", customerId: "a" }, { _tag: "Agent", agentId: "a" }]]
   * ```
   */
  readonly contexts?: ReadonlyArray<Context | readonly [Context, ...ReadonlyArray<unknown>]>;
  /**
   * The external systems the model calls, each as its class. Every answer an
   * operation's schemas allow, made of the scope's values, is tried.
   */
  readonly externals?: ReadonlyArray<{
    readonly name: string;
    readonly ops: Readonly<
      Record<string, { readonly success?: unknown; readonly error?: unknown }>
    >;
  }>;
  /**
   * The engine to run. `explicit` reaches every model a sequence of `depth`
   * commands can leave. `walk` keeps nothing: it follows one thing that can
   * happen after another for `depth` commands, many times over, so it reaches
   * sequences far longer than `explicit` has room for. What it finds broken is
   * broken; what it does not find, these walks did not come across.
   * @default "explicit"
   */
  readonly engine?: "explicit" | "walk" | "tla" | (string & {});
  /**
   * For the `tla` engine: the program of the TLA+ model checker it hands the
   * model to. The engine writes the model out as a TLA+ module, each way
   * through each command's handler as one action, and the checker checks
   * it: `warpspec`, on every core or on a GPU, or `everystate`, which is
   * known by its program's name and started with TLC's options. A rule it
   * does not write out stands `skipped`.
   * @default "warpspec", on the path
   */
  readonly checker?: string;
  /**
   * For `walk`: how many sequences to run, and the seed they are picked from.
   * The same seed picks the same sequences.
   * @default { count: 1000, seed: 0 }
   */
  readonly walks?: { readonly count?: number; readonly seed?: number };
  /**
   * The most models to reach before giving up. Each one waiting to be gone on
   * from is held in memory, about two kilobytes of it on the example bank.
   * Where it is met with a rule neither proved nor broken, longer sequences are
   * then tried at random: the same ones every time.
   * @default 1000000
   */
  readonly limit?: number;
  /**
   * The ways delivery goes wrong that every sequence is run with. The kernel
   * delivers an event to a policy at least once, and a saga can stop after a
   * step ran and before what it gave was kept, so both are on unless turned
   * off. Reactions that wait at the same time are always run in every order.
   */
  readonly faults?: {
    /**
     * Deliver an event to a policy a second time, where that can come to
     * something else: its handler called an external system, or a command it
     * sent was refused. The commands it sends get ids from the event, so an
     * instance that took one does nothing the second time.
     * @default true
     */
    readonly redeliver?: boolean;
    /**
     * Run a saga's step again, once in a sequence, where that can come to
     * something else. The commands a step sends get ids from the step.
     * @default true
     */
    readonly rerun?: boolean;
  };
  /**
   * Run the model's rewrites and compactions in a search, each on every
   * instance at any point, as an operator can. A rewrite is tried with every
   * value its input can take. One of an aggregate a view or a projection is
   * built from is not run, and the report says so. A proof runs them
   * whatever this says.
   * @default true
   */
  readonly rewrites?: boolean;
  /**
   * Prove what the engine can prove: a rule an aggregate declares of itself,
   * where nothing but the aggregate's own commands records on it. A rule it
   * proves stands `proved`, and holds of every state and every command.
   * @default true
   */
  readonly proofs?: boolean;
  /**
   * How many calls of each `decide` and of each rule the search makes to
   * write down in `Report.samples`, with what each was given and what it
   * gave: `Verify` makes them again of the code itself, and says where the
   * engine read it otherwise.
   * @default 0
   */
  readonly samples?: number;
  /**
   * Also report what the commands come to: each event a command records, each
   * rejection it is refused with and each state an instance comes to be in,
   * with the shortest sequence found that gets there. This is a search of
   * its own, of every sequence of up to `depth` commands the callers can send:
   * it leaves nothing out for the rules, and goes on past what breaks one.
   * @default false
   */
  readonly reach?: boolean | { /** @default 2 */ readonly depth?: number };
  /**
   * The ways of proving to try, each by the engine's name for it: `own`,
   * `relations`, `whole`, `each`, `across`, `tally`, `earned`, `settled`,
   * `kinds`, `decisions`. Left out, all of them are, which is what to check a model
   * with. Naming some holds each to what it proves by itself: the engine's
   * own tests do, since a way that proves what another does too would
   * otherwise never be seen to fail.
   */
  readonly passes?: ReadonlyArray<string>;
  /**
   * Ways of proving to try each by itself as well, by the same names. Which
   * rules each proves is in {@link Report.alone}, and nothing else of the
   * report is changed by it: the engine's own tests hold each to what it proves.
   */
  readonly alone?: ReadonlyArray<string>;
  /**
   * How the engine finds which rules nobody declared a proof leans on. Left
   * out, the solver says with each answer which it used, and nothing is
   * proved a second time unless it named one. `"proved"` proves everything
   * again with them left out, whatever the solver named: the engine's own
   * tests hold the first to the second.
   */
  readonly leans?: "named" | "proved";
  /**
   * Take whole numbers to stay ones JavaScript holds exactly, none past
   * `Number.MAX_SAFE_INTEGER`, and do not look for which proofs lean on it.
   * Left out, each rule whose proof does has {@link Rule.given}.
   * @default false
   */
  readonly exact?: boolean;
  /**
   * Prove no rule that holds only while whole numbers stay ones JavaScript
   * holds exactly. A rule of an aggregate whose whole numbers a command can
   * take past there is then not proved, and says which command: past it
   * `n + 1 === n`. It is searched for with the most that is exact, and is
   * `broken` where rounding breaks it. A handler that refuses what would take
   * a number past a limit of its own is shown to keep it exact.
   * @default false
   */
  readonly strict?: boolean;
  /**
   * The solver's program. Left out, it is the one the engine carries where
   * it was built with one, then `z3` where that is on the path, and
   * otherwise the solver `@alchemy.run/symbolic` depends on, built for
   * WebAssembly: nothing has to be installed.
   */
  readonly solver?: string;
  /**
   * A directory the solver's answers are kept in, so a question it answered
   * on an earlier run is not asked again. An answer is kept by the question's
   * whole text: a change to the model that changes a question asks it anew.
   * Each model has a file of its own there.
   * Left out, it is the one `SYMBOLIC_CACHE` names, or
   * `node_modules/.cache/symbolic` where there is a `node_modules`.
   * `false` keeps nothing.
   */
  readonly cache?: string | false;
  /**
   * The engine's program. Left out, it is the one `SYMBOLIC_BINARY`
   * names, the one built in this repository, or the one
   * `@alchemy.run/symbolic` ships for this platform.
   */
  readonly binary?: string;
}

export interface Rule {
  readonly name: string;
  /**
   * `invariant` holds wherever nothing is left to react. `eventually` holds
   * once nothing is scheduled either. Both are the model's, and are named as
   * it names them. `aggregate` is an aggregate's own invariant and
   * `transition` an aggregate's or a decision's: they hold wherever an
   * instance records, and are named `Account.NeverOverdrawn`. `relation` is
   * one of the model's, and holds of every choice of instances in every
   * model reached. `sometimes` is what the model says can happen.
   */
  readonly kind: "invariant" | "eventually" | "sometimes" | "relation" | "aggregate" | "transition";
  /**
   * `skipped` where the engine asked did not look at it. Otherwise
   * `broken`, with a sequence that breaks it, or `checked`: it held in every
   * model reached. `proved` is more: it holds of every state the aggregate's
   * rules allow and every command, with no most to how many. A `sometimes`
   * rule is `reached`, with a sequence that makes it true, or `unreached` in
   * as many commands as were searched.
   */
  readonly standing: "broken" | "checked" | "proved" | "reached" | "unreached" | "skipped";
  /**
   * What the proof of a rule that stands `proved` takes for granted.
   * `exact-numbers`: that whole numbers stay ones JavaScript holds exactly,
   * below 2^53, where a command can take one past there. Left out, it takes
   * nothing. `Report.assumed` says which command, and what would show it.
   */
  readonly given?: "exact-numbers";
  readonly trace?: ReadonlyArray<string>;
  /**
   * Why a rule that stands `checked` is not proved: what could break it from
   * a state the rules allow, with such a state where the solver gave one, or
   * what of the model the proof does not follow.
   */
  readonly unproved?: string;
  /**
   * The same as data, for whoever acts on a report: the kind of reason, what
   * was being run, the state and the input the solver gave, whether a search
   * reached that state, and what would change how the rule stands.
   */
  readonly why?: Why;
  /**
   * For a rule that stands `proved` only with rules nobody declared: each one
   * the proof needs, as source to declare under the aggregate's `invariants`.
   * A rule proved from what the model declares alone has none.
   */
  readonly inferred?: ReadonlyArray<Suggested>;
}

/** A state and an input a rule is not kept from. */
export interface Example {
  /** The command, decision or rewrite that was being run. */
  readonly by?: string;
  /** The way through it: `records Paid`. */
  readonly way?: string;
  /** Each field of the state the solver named. */
  readonly state?: Readonly<Record<string, unknown>>;
  /** Each field of the command it named. */
  readonly input?: Readonly<Record<string, unknown>>;
}

/** Where in the model's files a piece of code is. */
export interface At {
  readonly file: string;
  readonly line: number;
  /** The code, in a few words: `.length`. */
  readonly code?: string;
}

/** Why a rule is broken, not proved, or not reached. */
export interface Why extends Example {
  /**
   * - `not-inductive`: one step does not keep the rule, from a state the
   *   rules proved allow. The state need not be one that is reached.
   * - `schema-not-kept`: a step is not shown to leave a state the schema allows.
   * - `starts-false`: it is false of where an instance starts.
   * - `not-followed`: the proof does not follow some code, named in `at`. A
   *   search ran it, and the rule held: it is only the proof that is missing.
   * - `order-matters`: what a view holds goes by which of two instances'
   *   events it is given first, and a platform says nothing of that order.
   * - `not-run`: the engine could not run the rule, or the code it needs.
   * - `unbounded-whole-number`: a command can take a whole number past
   *   `Number.MAX_SAFE_INTEGER`.
   * - `solver-gave-up`: the solver gave no answer.
   * - `unreached`: a `sometimes` rule no sequence the search sent makes true.
   * - `broken`: the commands in the rule's `trace` make it false. `state` is
   *   what the last of them found, `after` what it left, and `by` which it was.
   */
  readonly reason:
    | "broken"
    | "not-inductive"
    | "schema-not-kept"
    | "starts-false"
    | "not-followed"
    | "order-matters"
    | "not-run"
    | "unbounded-whole-number"
    | "solver-gave-up"
    | "unreached";
  /**
   * For `broken`, what the rule is false of. For a rule of an aggregate or a
   * decision, the state the last command left. For one of the model's, each
   * instance and view it is given, under its name and id: `Room room-1`.
   */
  readonly after?: Readonly<Record<string, unknown>>;
  /** For `broken`, the instance that took the last command, by its id. */
  readonly id?: string;
  /** For `broken`, where the rule is written, and its text where it is one expression. */
  readonly rule?: At;
  /**
   * Whether a search reached `state`: `true`, with `reachedBy`; `false` where
   * the search reached every model its values make and it was none of them.
   * Left out where the search stopped before that.
   */
  readonly reached?: boolean;
  readonly reachedBy?: ReadonlyArray<string>;
  /** What each field of the aggregate's state held in the models reached. */
  readonly seen?: Readonly<
    Record<
      string,
      {
        /** The first few values, numbers least first. */
        readonly values: ReadonlyArray<unknown>;
        /** There were more, between `least` and `most`. */
        readonly more?: true;
        readonly least?: number;
        readonly most?: number;
      }
    >
  >;
  /** The search that says so: how many models, and whether those are all there are. */
  readonly searched?: {
    readonly states: number;
    readonly complete: boolean;
    readonly depth?: number;
  };
  /** The code the proof does not follow. */
  readonly at?: At;
  /** The rules nobody declared that were tried of the aggregate, and whether each is kept. */
  readonly tried?: ReadonlyArray<{
    readonly name: string;
    readonly rule?: string;
    readonly kept: boolean;
  }>;
  /** For `unreached`: each command the search sent, with the values tried for its fields. */
  readonly sent?: ReadonlyArray<{
    readonly name: string;
    readonly fields: Readonly<Record<string, ReadonlyArray<unknown>>>;
  }>;
  /** What would change it, the likeliest first. */
  readonly fixes: ReadonlyArray<Fix>;
}

/** A rule to declare, as source. */
export interface Suggested {
  /** The aggregate to declare it under, in its `invariants`. */
  readonly aggregate: string;
  /** A name made from what it says: `HeldIsNotAboveBalance`. None for one the solver found. */
  readonly name?: string;
  /**
   * The rule as TypeScript: `(wallet) => wallet.held <= wallet.balance`. The
   * engine declared this text in place of what it proved with, and the proofs
   * stood. Left out where the rule could not be written so.
   */
  readonly rule?: string;
  /**
   * `guess`: a simple thing tried of whole numbers. `kind`: a declared rule
   * said of another kind of state. `solver`: what the solver found the rule
   * rests on, in the solver's own wording, which another solver may word
   * otherwise: a simpler rule that implies it pins the proof as well.
   */
  readonly from: "guess" | "kind" | "solver";
  /** What breaks the rule where this is not taken. */
  readonly without?: Example;
}

/** One thing that would change how a rule stands. */
export type Fix =
  /** Declare a rule of the aggregate: the one given, or one that rules out `excludes`. */
  | {
      readonly fix: "declare";
      readonly aggregate: string;
      readonly name?: string;
      readonly rule?: string;
      readonly excludes?: Readonly<Record<string, unknown>>;
    }
  /** Give a field of a command a most: `check` is the check to add to its schema. */
  | {
      readonly fix: "bound";
      readonly command: string;
      readonly field: string;
      readonly check: string;
    }
  /** Write the code another way. */
  | { readonly fix: "rewrite"; readonly at?: At; readonly instead?: string }
  /** Search further: the option of `Verify.model` to change. */
  | { readonly fix: "search"; readonly option: "depth" | "limit" | "values" }
  /** Start an instance where the rule holds. */
  | { readonly fix: "initial"; readonly aggregate: string }
  /** Install a solver, or ask it less. */
  | { readonly fix: "solver" }
  /** Have `by` refuse `command` where it breaks the rule: `at` is where it is decided. */
  | { readonly fix: "refuse"; readonly command: string; readonly by: string; readonly at?: At }
  /** Change what happens at `step`, which no caller sent: a reaction, or time passing. */
  | { readonly fix: "react"; readonly step: string }
  /** Add what is missing: nothing is left to react, and an `eventually` rule is still false. */
  | { readonly fix: "settle" }
  /** Send this from `state`, which is reached: it breaks the rule, or does what the proof does not follow. */
  | {
      readonly fix: "try";
      readonly command: string;
      readonly input?: Readonly<Record<string, unknown>>;
    }
  /** Change the rule, where the business allows what breaks it. */
  | { readonly fix: "relax"; readonly at?: At };

/** Code the engine did not run. */
export interface NotRun {
  readonly file?: string;
  readonly line?: number;
  /** What it is: `the operator **`. */
  readonly code: string;
  /**
   * - `throws`: the real code throws there too, so it is the model that is
   *   at fault.
   * - `unsupported`: the engine has no way to run it. The code may be right.
   * - `left-out`: a part of the model the search was not given what it needs for.
   */
  readonly kind: "throws" | "unsupported" | "left-out";
  /** The rule that needs it, where it is a rule that did not run. */
  readonly rule?: string;
  /** What to do about it. There is always something. */
  readonly instead: string;
}

export interface Report {
  readonly engine: string;
  readonly depth: number | "any";
  readonly millis: number;
  /** The models reached, each counted once. */
  readonly states: number;
  /** The ones with nothing left to react: where the rules were looked at. */
  readonly settled: number;
  readonly transitions: number;
  /**
   * Every model within the depth was reached. With a depth of `"any"`, no
   * sequence of any length leaves a model that was not reached.
   */
  readonly complete: boolean;
  readonly rules: ReadonlyArray<Rule>;
  /** Code the engine did not run: the report says nothing of it. */
  readonly unread?: ReadonlyArray<string>;
  /** The same as data: each with its file and line, and what to write instead where known. */
  readonly notRun?: ReadonlyArray<NotRun>;
  /** What the options chose to leave out, such as what an operator runs. */
  readonly left?: ReadonlyArray<string>;
  /**
   * With proofs: how many questions they came to, and how many of those the
   * solver was asked. The rest it had answered before, in this run or in one
   * whose answers were kept.
   */
  readonly questions?: { readonly asked: number; readonly solved: number };
  /**
   * What the proofs took for granted, where one leans on it and it is not
   * shown: a command not shown to keep whole numbers ones JavaScript holds
   * exactly, with a state and a command it would not from.
   */
  readonly assumed?: ReadonlyArray<string>;
  /**
   * The rules a proof settled that a search then broke. Every proved rule is
   * looked at again by a short search of its own: one it breaks stands
   * `broken`, with the commands that break it, and is named here. A proof
   * that is right is never here, so anything here is a fault of the engine.
   * So is a question the solver could not read, which is named here too:
   * the engine wrote it, and nothing is proved by it.
   */
  readonly refuted?: ReadonlyArray<string>;
  /** The rules each way of proving {@link Options.alone} names proves by itself. */
  readonly alone?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** With `Options.reach`: what a search of everything the callers can send came to. */
  readonly reach?: {
    readonly depth: number;
    readonly states: number;
    /** Every model within the depth was looked at. */
    readonly complete: boolean;
    readonly reached: ReadonlyArray<Reached>;
  };
  /** Calls of the model's handlers and rules the search made: see `Options.samples`. */
  readonly samples?: ReadonlyArray<unknown>;
  /**
   * What a search sends: each command a caller can send, with the values tried
   * for each field of its input, and who sends them.
   */
  readonly tried?: {
    readonly commands: ReadonlyArray<{
      readonly name: string;
      readonly fields: Readonly<Record<string, ReadonlyArray<unknown>>>;
    }>;
    readonly contexts: Readonly<Record<string, ReadonlyArray<unknown>>>;
    /**
     * The fields given a number a failed proof named, each as `Command.field`:
     * a solver's example of what breaks a rule, handed to the search. Another
     * solver names other numbers.
     */
    readonly named?: ReadonlyArray<string>;
    /** What each operation of each external system is taken to answer. */
    readonly externals?: Readonly<
      Record<
        string,
        Readonly<
          Record<
            string,
            { readonly success: ReadonlyArray<unknown>; readonly errors: ReadonlyArray<unknown> }
          >
        >
      >
    >;
  };
}

/** The engine could not be started, or could not read the model. */
/**
 * Something a command can come to: an event it records, a rejection it is
 * refused with, or a state an instance of the aggregate comes to be in.
 */
export interface Reached {
  /** The aggregate that handles the command: `null` for one a decision implements. */
  readonly by: string | null;
  /** The command, by its tag: the aggregate again for a state. */
  readonly command: string;
  readonly kind: "records" | "rejects" | "state";
  readonly tag: string;
  /** The shortest sequence found that gets there. */
  readonly trace: ReadonlyArray<string>;
}

/**
 * Everything the model declares a command can come to, and every state an
 * aggregate's schema names: what `Report.reach` is read against.
 */
export const declared = (model: Model.Any): ReadonlyArray<Omit<Reached, "trace">> => {
  const definitions = (
    model as unknown as {
      readonly definitions: {
        readonly aggregates: ReadonlyArray<{
          readonly aggregateName: string;
          readonly definition: {
            readonly commands: ReadonlyArray<Named>;
            readonly state?: { readonly ast?: unknown };
          };
        }>;
        readonly decisions: ReadonlyArray<{ readonly command: Named }>;
      };
    }
  ).definitions;
  const of = (by: string | null, command: Named): ReadonlyArray<Omit<Reached, "trace">> => [
    ...(command.events ?? []).map((event) => ({
      by,
      command: command.tag,
      kind: "records" as const,
      tag: event.tag,
    })),
    ...(command.rejects ?? []).flatMap((rejection) =>
      rejection.tag === undefined
        ? []
        : [{ by, command: command.tag, kind: "rejects" as const, tag: rejection.tag }],
    ),
  ];
  /** The tags a state's schema names: one for each member that has a literal `_tag`. */
  const tags = (type: Type | undefined): ReadonlyArray<string> =>
    type === undefined
      ? []
      : type.t === "union"
        ? type.of.flatMap(tags)
        : type.t === "struct" &&
            type.fields._tag?.t === "lit" &&
            typeof type.fields._tag.value === "string"
          ? [type.fields._tag.value]
          : [];
  return [
    ...definitions.aggregates.flatMap((aggregate) => [
      ...aggregate.definition.commands.flatMap((command) => of(aggregate.aggregateName, command)),
      ...tags(typeOf(aggregate.definition.state?.ast)).map((tag) => ({
        by: aggregate.aggregateName,
        command: aggregate.aggregateName,
        kind: "state" as const,
        tag,
      })),
    ]),
    ...definitions.decisions.flatMap((decision) => of(null, decision.command)),
  ];
};

export class NativeError extends Data.TaggedError("NativeError")<{ readonly reason: string }> {}

/** What a view or a projection reads: an aggregate, or a view. */
interface Source {
  readonly aggregateName?: string;
  readonly viewName?: string;
  readonly definition?: { readonly key?: Keyed };
}

/** A rewrite or a compaction: something besides its commands that records on an aggregate. */
interface Writer {
  readonly name: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly definition: {
    readonly of: { readonly aggregateName: string };
    readonly delete?: true;
  };
}

/** What a schema says a value is, as far as the engine's proofs read it. */
type Type =
  /** `decimal` is a `BigDecimal`: a proof reads it as the exact number it is, and its scale. */
  /** `absent` is a field that may not be there, which is not one that holds `undefined`. */
  | { readonly t: "bool" | "null" | "undef" | "absent" | "decimal" | "any" }
  /** A text, and how long its schema holds it to be, as `text.length` counts it. */
  | { readonly t: "string"; readonly min?: number; readonly max?: number }
  /** A list: `of` is what each thing in it is, or anything where its places differ. */
  | { readonly t: "list"; readonly of: Type }
  | { readonly t: "lit"; readonly value: string | number | boolean | null }
  | {
      readonly t: "num";
      readonly int: boolean;
      /** Held to be finite: neither `NaN` nor an infinity. A whole number is. */
      readonly finite?: true;
      readonly min?: number;
      readonly max?: number;
      readonly xmin?: number;
      readonly xmax?: number;
    }
  /** A `bigint`, with each bound its schema holds it to written out in full. */
  | {
      readonly t: "big";
      readonly min?: string;
      readonly max?: string;
      readonly xmin?: string;
      readonly xmax?: string;
    }
  | { readonly t: "struct"; readonly fields: Readonly<Record<string, Type>> }
  | { readonly t: "union"; readonly of: ReadonlyArray<Type> };

/** A check on a number or a text, as the schema keeps it. */
interface Check {
  readonly annotations?: {
    readonly representation?: {
      readonly id?: string;
      readonly payload?: {
        readonly minimum?: number;
        readonly maximum?: number;
        readonly exclusiveMinimum?: number;
        readonly exclusiveMaximum?: number;
        readonly minLength?: number;
        readonly maxLength?: number;
      } | null;
    };
  };
}

/**
 * What a schema says of its values. A check it does not know is left out: a
 * proof then holds of more values than the schema allows, which is still a
 * proof. A shape it does not know is `any`, and nothing is proved through it.
 */
const typeOf = (ast: unknown): Type => {
  const node = ast as
    | {
        readonly _tag: string;
        readonly literal?: string | number | boolean | null;
        readonly types?: ReadonlyArray<unknown>;
        readonly checks?: ReadonlyArray<Check>;
        readonly indexSignatures?: ReadonlyArray<unknown>;
        readonly propertySignatures?: ReadonlyArray<{
          readonly name: PropertyKey;
          readonly type: { readonly context?: { readonly isOptional?: boolean } };
        }>;
        readonly elements?: ReadonlyArray<unknown>;
        readonly rest?: ReadonlyArray<unknown>;
        readonly typeParameters?: ReadonlyArray<unknown>;
        readonly annotations?: { readonly representation?: { readonly id?: string } };
      }
    | undefined;
  switch (node?._tag) {
    case "String": {
      let min = 0;
      let max = Infinity;
      for (const check of node.checks ?? []) {
        const { id, payload } = check.annotations?.representation ?? {};
        if (id === "effect/schema/isMinLength") min = Math.max(min, payload?.minLength ?? 0);
        if (id === "effect/schema/isMaxLength") max = Math.min(max, payload?.maxLength ?? Infinity);
        if (id === "effect/schema/isBetweenLength") {
          min = Math.max(min, payload?.minimum ?? 0);
          max = Math.min(max, payload?.maximum ?? Infinity);
        }
      }
      return {
        t: "string",
        ...(min > 0 ? { min } : {}),
        ...(max === Infinity ? {} : { max }),
      };
    }
    case "Boolean":
      return { t: "bool" };
    case "Null":
      return { t: "null" };
    case "Undefined":
      return { t: "undef" };
    case "Literal":
      return node.literal === undefined || typeof node.literal === "bigint"
        ? { t: "any" }
        : { t: "lit", value: node.literal };
    case "Number": {
      let type: Extract<Type, { readonly t: "num" }> = { t: "num", int: false };
      for (const check of node.checks ?? []) {
        const { id, payload } = check.annotations?.representation ?? {};
        if (id === "effect/schema/isInt") type = { ...type, int: true };
        if (id === "effect/schema/isFinite") type = { ...type, finite: true };
        const most = (a: number | undefined, b: number | undefined, pick: typeof Math.max) =>
          a === undefined ? b : b === undefined ? a : pick(a, b);
        if (
          id === "effect/schema/isBetween" ||
          id === "effect/schema/isGreaterThan" ||
          id === "effect/schema/isGreaterThanOrEqualTo" ||
          id === "effect/schema/isLessThan" ||
          id === "effect/schema/isLessThanOrEqualTo"
        ) {
          const min = most(type.min, payload?.minimum, Math.max);
          const max = most(type.max, payload?.maximum, Math.min);
          const xmin = most(type.xmin, payload?.exclusiveMinimum, Math.max);
          const xmax = most(type.xmax, payload?.exclusiveMaximum, Math.min);
          type = {
            t: "num",
            int: type.int,
            ...(type.finite ? { finite: true as const } : {}),
            ...(min === undefined ? {} : { min }),
            ...(max === undefined ? {} : { max }),
            ...(xmin === undefined ? {} : { xmin }),
            ...(xmax === undefined ? {} : { xmax }),
          };
        }
      }
      return type;
    }
    case "BigInt": {
      const bounds: { min?: bigint; max?: bigint; xmin?: bigint; xmax?: bigint } = {};
      const tighter = (key: keyof typeof bounds, given: unknown, below: boolean) => {
        if (typeof given !== "string" && typeof given !== "bigint") return;
        const bound = BigInt(given);
        const held = bounds[key];
        bounds[key] = held === undefined || (below ? bound > held : bound < held) ? bound : held;
      };
      for (const check of node.checks ?? []) {
        const { id, payload } = check.annotations?.representation ?? {};
        if (!id?.endsWith("BigInt")) continue;
        tighter("min", payload?.minimum, true);
        tighter("xmin", payload?.exclusiveMinimum, true);
        tighter("max", payload?.maximum, false);
        tighter("xmax", payload?.exclusiveMaximum, false);
      }
      const written = (bound: bigint | undefined) => (bound === undefined ? undefined : `${bound}`);
      return {
        t: "big",
        ...(bounds.min === undefined ? {} : { min: written(bounds.min) }),
        ...(bounds.max === undefined ? {} : { max: written(bounds.max) }),
        ...(bounds.xmin === undefined ? {} : { xmin: written(bounds.xmin) }),
        ...(bounds.xmax === undefined ? {} : { xmax: written(bounds.xmax) }),
      };
    }
    case "Union":
      return { t: "union", of: (node.types ?? []).map(typeOf) };
    case "Objects":
      if ((node.indexSignatures ?? []).length > 0) return { t: "any" };
      return {
        t: "struct",
        fields: Object.fromEntries(
          (node.propertySignatures ?? []).flatMap((property) =>
            typeof property.name === "string"
              ? [
                  [
                    property.name,
                    property.type.context?.isOptional === true
                      ? {
                          t: "union" as const,
                          of: [{ t: "absent" as const }, typeOf(property.type)],
                        }
                      : typeOf(property.type),
                  ],
                ]
              : [],
          ),
        ),
      };
    // A list, whatever it holds: a proof takes nothing of its items but what a rule says.
    case "Arrays":
      return {
        t: "list",
        of:
          (node.elements ?? []).length === 0 && node.rest?.length === 1
            ? typeOf(node.rest[0])
            : { t: "any" },
      };
    // An Option is nothing, or something of what it is declared with.
    case "Declaration":
      if (
        node.annotations?.representation?.id === "effect/schema/Option" &&
        node.typeParameters?.length === 1
      )
        return {
          t: "union",
          of: [
            { t: "struct", fields: { _tag: { t: "lit", value: "None" } } },
            {
              t: "struct",
              fields: { _tag: { t: "lit", value: "Some" }, value: typeOf(node.typeParameters[0]) },
            },
          ],
        };
      if (node.annotations?.representation?.id === "effect/schema/BigDecimal")
        return { t: "decimal" };
      return { t: "any" };
    default:
      return { t: "any" };
  }
};

/** How many values are made of a schema the engine makes none of: as many as it tries ids. */
const MADE = 2;

/**
 * Values of a schema held to a check the engine makes no value of, such as a pattern: made by
 * effect's own `Arbitrary`, which knows what a check allows. They are the same each time, and
 * for every field of one schema, so that two commands of one id name one instance. Nothing
 * where none is found.
 */
const madeOf = (ast: SchemaAST.AST): ReadonlyArray<unknown> => {
  // It throws of a schema it can make nothing of.
  const made = Effect.try({
    try: () => Arbitrary.schema(Schema.make(SchemaAST.toType(ast))),
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap((of) => Arbitrary.sampleEffect(of, { count: 8 * MADE, seed: 1 })),
    Effect.orElseSucceed((): ReadonlyArray<unknown> => []),
    Effect.runSync,
  );
  return [...new Set(made)].slice(0, MADE);
};

/** What a schema says of its values, whole: what the engine makes the values to try from. */
type Shape = { readonly k: string; readonly [key: string]: unknown };

const shapeOf = (ast: unknown): Shape => {
  const node = ast as
    | {
        readonly _tag: string;
        readonly literal?: unknown;
        readonly types?: ReadonlyArray<unknown>;
        readonly checks?: ReadonlyArray<
          Check & {
            readonly annotations?: {
              readonly representation?: {
                readonly payload?: Readonly<Record<string, unknown>> | null;
              };
            };
          }
        >;
        readonly annotations?: { readonly examples?: ReadonlyArray<unknown> };
        readonly indexSignatures?: ReadonlyArray<unknown>;
        readonly propertySignatures?: ReadonlyArray<{
          readonly name: PropertyKey;
          readonly type: { readonly context?: { readonly isOptional?: boolean } };
        }>;
        readonly elements?: ReadonlyArray<unknown>;
        readonly rest?: ReadonlyArray<unknown>;
        readonly parts?: ReadonlyArray<unknown>;
      }
    | undefined;
  // Said after a check, a schema's examples are kept with the check.
  const examples =
    node?.annotations?.examples ??
    (node?.checks ?? [])
      .map(
        (check) =>
          (check.annotations as { readonly examples?: ReadonlyArray<unknown> } | undefined)
            ?.examples,
      )
      .findLast((given) => given !== undefined);
  const given = examples !== undefined && examples.length > 0 ? { examples } : {};
  /** The same shape with values to try, where its checks are ones the engine makes none of. */
  const filled = (shape: Shape): Shape => {
    if ("examples" in shape || !("patterns" in shape || "opaque" in shape)) return shape;
    const made = madeOf(ast as SchemaAST.AST);
    return made.length === 0 ? shape : { ...shape, examples: made };
  };
  switch (node?._tag) {
    case "String": {
      let shape: Shape = { k: "string", ...given };
      const patterns: Array<string> = [];
      for (const check of node.checks ?? []) {
        const { id, payload } = check.annotations?.representation ?? {};
        const held = (payload ?? {}) as Readonly<Record<string, unknown>>;
        if (id === "effect/schema/isMinLength") shape = { ...shape, min: held.minLength };
        else if (id === "effect/schema/isMaxLength") shape = { ...shape, max: held.maxLength };
        else if (id === "effect/schema/isPattern") patterns.push(String(held.source));
        else shape = { ...shape, opaque: true };
      }
      return filled(patterns.length > 0 ? { ...shape, patterns } : shape);
    }
    case "Number": {
      const type = typeOf(ast);
      const known = new Set([
        "effect/schema/isInt",
        "effect/schema/isFinite",
        "effect/schema/isBetween",
        "effect/schema/isGreaterThan",
        "effect/schema/isGreaterThanOrEqualTo",
        "effect/schema/isLessThan",
        "effect/schema/isLessThanOrEqualTo",
      ]);
      const opaque = (node.checks ?? []).some(
        (check) => !known.has(check.annotations?.representation?.id ?? ""),
      );
      const { t: _, ...bounds } = type as { readonly t: string };
      return filled({ k: "number", ...bounds, ...given, ...(opaque ? { opaque: true } : {}) });
    }
    case "BigInt": {
      const { t: _, ...bounds } = typeOf(ast) as { readonly t: string };
      const opaque = (node.checks ?? []).some(
        (check) => !(check.annotations?.representation?.id ?? "").endsWith("BigInt"),
      );
      return filled({ k: "bigint", ...bounds, ...given, ...(opaque ? { opaque: true } : {}) });
    }
    case "Boolean":
      return { k: "boolean" };
    case "Null":
      return { k: "null" };
    case "Undefined":
      return { k: "undefined" };
    case "Literal":
      return typeof node.literal === "bigint" || node.literal === undefined
        ? { k: "unknown", ...given }
        : { k: "literal", value: node.literal };
    case "Union":
      return { k: "union", of: (node.types ?? []).map(shapeOf) };
    case "Objects": {
      const properties = node.propertySignatures ?? [];
      if (properties.length === 0 && (node.indexSignatures ?? []).length > 0)
        return { k: "record", ...given };
      const tag = properties.find((property) => property.name === "_tag")?.type as
        | { readonly _tag?: string; readonly literal?: unknown }
        | undefined;
      return {
        k: "struct",
        ...(tag?._tag === "Literal" && typeof tag.literal === "string" ? { tag: tag.literal } : {}),
        fields: properties.flatMap((property) =>
          typeof property.name === "string"
            ? [
                {
                  name: property.name,
                  type: shapeOf(property.type),
                  ...(property.type.context?.isOptional === true ? { optional: true } : {}),
                },
              ]
            : [],
        ),
      };
    }
    case "Arrays":
      return {
        k: "array",
        elements: (node.elements ?? []).map(shapeOf),
        rest: node.rest?.[0] === undefined ? null : shapeOf(node.rest[0]),
      };
    case "TemplateLiteral":
      return { k: "template", parts: (node.parts ?? []).map(shapeOf) };
    case "Declaration":
      return (node.annotations as { readonly representation?: { readonly id?: string } })
        ?.representation?.id === "effect/schema/BigDecimal"
        ? { k: "decimal", ...given, ...((node.checks ?? []).length > 0 ? { opaque: true } : {}) }
        : { k: "unknown", ...given };
    default:
      return { k: "unknown", ...given };
  }
};

/** The shape of each field of a class: a command's, a rewrite's. */
const shapesOf = (fields: Readonly<Record<string, unknown>>): Readonly<Record<string, Shape>> =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([key]) => key !== "_tag")
      .map(([key, schema]) => [key, shapeOf((schema as { readonly ast?: unknown }).ast)]),
  );

/**
 * A schema an operation answers with, as the engine is given it: a class's own type says
 * nothing of what it holds, so a class is its fields, as a struct.
 */
const answerSchema = (schema: unknown): unknown => {
  const fields = (schema as { readonly fields?: Schema.Struct.Fields }).fields;
  return fields === undefined ? schema : Schema.Struct(fields);
};

/** What an operation can answer, as a shape: a schema's, a list's, or a record of one for each field. */
const answerShape = (shape: unknown): Shape | undefined =>
  shape === undefined
    ? undefined
    : Array.isArray(shape)
      ? { k: "union", of: shape.map((one) => answerShape(one)!) }
      : (shape as { readonly ast?: unknown }).ast !== undefined
        ? shapeOf((answerSchema(shape) as { readonly ast?: unknown }).ast)
        : {
            k: "struct",
            fields: Object.entries(shapesOf(shape as Readonly<Record<string, unknown>>)).map(
              ([name, type]) => ({ name, type }),
            ),
          };

/** What keys a view or a projection: an aggregate, or a schema of values. */
interface Keyed {
  readonly aggregateName?: string;
}

interface Named {
  readonly name: string;
  readonly tag: string;
  readonly events?: ReadonlyArray<{ readonly tag: string }>;
  readonly rejects?: ReadonlyArray<{ readonly name: string; readonly tag?: string }>;
  readonly fields: Readonly<Record<string, unknown>>;
}

type Sample = string | number | boolean | null | { readonly [key: string]: Sample };

/** The most values tried for one field that is a record: each of its own fields multiplies them. */
const MOST = 24;

/** Values of the shape a schema describes, made of the scope's ids and numbers. */
const shaped = (ast: SchemaAST.AST | undefined, scope: Required<Scope>): ReadonlyArray<Sample> => {
  const node = ast as unknown as
    | {
        readonly _tag: string;
        readonly literal?: string | number | boolean;
        readonly types?: ReadonlyArray<SchemaAST.AST>;
        readonly propertySignatures?: ReadonlyArray<{
          readonly name: PropertyKey;
          readonly type: SchemaAST.AST;
        }>;
      }
    | undefined;
  switch (node?._tag) {
    case "String":
      return scope.ids;
    case "Number":
      return scope.numbers;
    case "Boolean":
      return [false, true];
    case "Null":
      return [null];
    case "Literal":
      return node.literal === undefined ? [] : [node.literal];
    case "Union":
      return (node.types ?? []).flatMap((type) => shaped(type, scope));
    case "Objects": {
      let made: ReadonlyArray<{ readonly [key: string]: Sample }> = [{}];
      for (const property of node.propertySignatures ?? []) {
        const values = shaped(property.type, scope);
        made = made
          .flatMap((record) =>
            values.map((value) => ({ ...record, [String(property.name)]: value })),
          )
          .slice(0, MOST);
      }
      return made;
    }
    default:
      return [];
  }
};

/** The values tried for one field: what its schema allows of the scope's. */
const valuesOf = (schema: unknown, scope: Required<Scope>): ReadonlyArray<Sample> => {
  const accepts = Schema.is(schema as Schema.Schema<unknown>);
  return shaped((schema as { readonly ast?: SchemaAST.AST }).ast, scope).filter((value) =>
    accepts(value),
  );
};

/** What an operation can answer: a schema, a list of them, or a record of one for each field. */
const answersOf = (shape: unknown, scope: Required<Scope>): ReadonlyArray<Sample> => {
  if (shape === undefined) return [];
  if (Array.isArray(shape)) return shape.flatMap((one) => answersOf(one, scope));
  if ((shape as { readonly ast?: unknown }).ast !== undefined)
    return valuesOf(answerSchema(shape), scope);
  let made: ReadonlyArray<{ readonly [key: string]: Sample }> = [{}];
  for (const [key, schema] of Object.entries(shape as Readonly<Record<string, unknown>>)) {
    const values = valuesOf(schema, scope);
    made = made
      .flatMap((record) => values.map((value) => ({ ...record, [key]: value })))
      .slice(0, MOST);
  }
  return made;
};

/** Where `@alchemy.run/symbolic` is installed: the engine and a solver come with it. */
const packaged = (): string | undefined => {
  try {
    return dirname(createRequire(import.meta.url).resolve("@alchemy.run/symbolic/package.json"));
  } catch {
    return undefined;
  }
};

/**
 * Where the package of this platform's engine is installed, with the solver
 * built into it: `@alchemy.run/symbolic` lists one for each platform,
 * and a package manager installs the one that fits. It is found from where
 * `@alchemy.run/symbolic` is, which is what depends on it. `undefined`
 * where none is: optional dependencies were left out, or `node_modules` was
 * copied from another machine.
 */
const platformed = (home: string): string | undefined => {
  try {
    return dirname(
      createRequire(join(home, "package.json")).resolve(
        `@alchemy.run/symbolic-${process.platform}-${process.arch}/package.json`,
      ),
    );
  } catch {
    return undefined;
  }
};

/** A setting read from the environment, through whatever provides configuration: none where it is not set. */
const setting = (name: string): Effect.Effect<string | undefined> =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
    Effect.map((value) => (value === "" ? undefined : value)),
  );

/**
 * The engine's program: the one named, which `check` reads from
 * `SYMBOLIC_BINARY`, then the one built in this repository, then the one
 * this platform's package holds, with the solver in it, then the one
 * `@alchemy.run/symbolic` carries for this platform. `undefined` where
 * there is none.
 */
export const binary = (named?: string): string | undefined => {
  if (named !== undefined && named !== "") return named;
  const program = process.platform === "win32" ? "symbolic.exe" : "symbolic";
  const local = fileURLToPath(
    new URL(`../../../crates/target/release/${program}`, import.meta.url),
  );
  if (existsSync(local)) return local;
  const home = packaged();
  if (home === undefined) return undefined;
  // The one with the solver in it, where the package of this platform is installed.
  const whole = platformed(home);
  const fitted = whole === undefined ? undefined : join(whole, "bin", program);
  if (fitted !== undefined && existsSync(fitted)) return fitted;
  const shipped = join(home, "bin", `${process.platform}-${process.arch}`, program);
  return existsSync(shipped) ? shipped : undefined;
};

/**
 * Where the solver's answers are kept from one run to the next: see
 * `Options.cache`. `named` is what `SYMBOLIC_CACHE` says.
 */
const cacheOf = (given: string | false | undefined, named?: string): string | undefined => {
  if (given === false) return undefined;
  if (given !== undefined) return given;
  if (named !== undefined && named !== "") return named;
  const modules = join(process.cwd(), "node_modules");
  return existsSync(modules) ? join(modules, ".cache", "symbolic") : undefined;
};

/**
 * The solver to ask where the engine carries none and no `z3` is installed:
 * the one `@alchemy.run/symbolic` depends on, built for WebAssembly and
 * run under Node. It answers the same, about twice as slowly. The engine
 * chooses: one built into it comes first, then `z3` on the path, then this.
 */
export const fallback = (): { readonly fallback?: Array<string> } => {
  const home = packaged();
  if (home === undefined) return {};
  return {
    fallback: [
      process.versions.bun === undefined ? process.execPath : "node",
      join(home, "bin", "z3.mjs"),
    ],
  };
};

/**
 * The times a command can be handled at, in milliseconds after the engine's
 * clock starts (where a `Story`'s does), in order.
 */
export const timesOf = (options: Pick<Options, "times" | "scope">): ReadonlyArray<number> =>
  (options.times ?? options.scope?.times ?? ["0 millis", "1 day"]).map((time) =>
    Duration.toMillis(Duration.fromInputUnsafe(time)),
  );

/** What the engine is started with: see `crates/symbolic/src/model.rs`. */
export const request = (model: Model.Any, options: Options, kept?: string) => {
  // No values are named: the engine makes them from what each schema says.
  const derive = options.scope === undefined;
  const contexts = (options.contexts ?? []).map((given) =>
    "name" in given
      ? { context: given, values: undefined }
      : { context: given[0], values: given.slice(1) },
  );
  const scope: Required<Scope> = {
    ids: options.scope?.ids ?? ["a", "b"],
    numbers: options.scope?.numbers ?? [0, 1, 2],
    fields: options.scope?.fields ?? {},
    times: options.times ?? options.scope?.times ?? ["0 millis", "1 day"],
  };
  const callers = new Set(
    options.apis.flatMap((api) =>
      (api as unknown as { readonly commands: ReadonlyArray<Named> }).commands.map(
        (command) => command.tag,
      ),
    ),
  );
  const definitions = model as unknown as {
    readonly definitions: {
      readonly policies: ReadonlyArray<{
        readonly policyName: string;
        readonly definition: {
          readonly from: Source | ReadonlyArray<Source>;
          readonly key?: Keyed;
          readonly on: ReadonlyArray<{ readonly name: string }>;
        };
      }>;
      readonly decisions: ReadonlyArray<{
        readonly name: string;
        readonly command: Named;
        readonly definition: {
          readonly reads: Readonly<Record<string, { readonly aggregateName: string }>>;
        };
      }>;
      readonly views: ReadonlyArray<{
        readonly viewName: string;
        readonly definition: {
          readonly from: ReadonlyArray<Source>;
          readonly key?: Keyed;
          readonly state?: unknown;
          readonly events?: ReadonlyArray<{ readonly tag: string }>;
        };
      }>;
      readonly rewrites?: ReadonlyArray<Writer>;
      readonly compactions?: ReadonlyArray<Writer>;
      readonly projections: ReadonlyArray<{
        readonly projectionName: string;
        readonly definition: {
          readonly from: ReadonlyArray<Source>;
          readonly key?: Keyed;
          readonly on: ReadonlyArray<{ readonly name: string }>;
        };
      }>;
    };
    readonly aggregates: ReadonlyArray<{
      readonly aggregateName: string;
      readonly definition: {
        readonly commands: ReadonlyArray<Named>;
        readonly events?: ReadonlyArray<Named>;
        readonly state?: { readonly ast?: unknown };
      };
    }>;
    readonly sagas?: ReadonlyArray<{
      readonly sagaName: string;
      readonly definition?: { readonly input?: Readonly<Record<string, unknown>> };
    }>;
    readonly modelName: string;
  };
  const sourceName = (source: Source) => source.aggregateName ?? source.viewName ?? "?";
  const keyOf = (key: Keyed | undefined) =>
    key?.aggregateName === undefined ? {} : { key: key.aggregateName };
  // A source keyed as its reader is needs no `keyOf`: each of its instances is a key.
  const own = (reader: { readonly from: ReadonlyArray<Source>; readonly key?: Keyed }) =>
    reader.from
      .filter(
        (source) =>
          (source.viewName === undefined ? source : source.definition?.key) === reader.key,
      )
      .map(sourceName);
  /** What a class's fields say it is: an event's, a command's, a rewrite's. */
  const inputOf = (fields: Readonly<Record<string, unknown>>) => ({
    t: "struct" as const,
    fields: Object.fromEntries(
      Object.entries(fields)
        .filter(([key]) => key !== "_tag")
        .map(([key, schema]) => [key, typeOf((schema as { readonly ast?: unknown }).ast)]),
    ),
  });
  /** The fields of a class that `values` names values for. */
  const named = (fields: Readonly<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.keys(fields).flatMap((key) =>
        options.values?.[key] === undefined ? [] : [[key, options.values[key]]],
      ),
    );
  const commandOf = (command: Named) => ({
    name: command.name,
    caller: callers.has(command.tag),
    // What a reaction that sends it can be refused with: a proof follows each.
    ...(command.rejects === undefined ? {} : { rejects: command.rejects.map((one) => one.name) }),
    input: {
      t: "struct" as const,
      fields: Object.fromEntries(
        Object.entries(command.fields)
          .filter(([key]) => key !== "_tag")
          .map(([key, schema]) => [key, typeOf((schema as { readonly ast?: unknown }).ast)]),
      ),
    },
    ...(derive
      ? { shape: shapesOf(command.fields), fields: named(command.fields) }
      : {
          fields: Object.fromEntries(
            Object.entries(command.fields)
              .filter(([key]) => key !== "_tag")
              .map(([key, schema]) => [key, scope.fields[key] ?? valuesOf(schema, scope)]),
          ),
        }),
  });
  return {
    source: typeof options.source === "string" ? options.source : fileURLToPath(options.source),
    model: definitions.modelName,
    // A package the model imports is found as the program running it finds it.
    ...(process.versions.bun === undefined
      ? {}
      : { conditions: ["bun", "node", "import", "module-sync", "default"] }),
    depth: options.depth === "any" ? ANY : (options.depth ?? (derive ? ANY : 2)),
    ...(derive ? { derive: true } : {}),
    ...(derive && options.depth === undefined ? { open: true } : {}),
    ...(options.reach === undefined || options.reach === false
      ? {}
      : { reach: options.reach === true ? 2 : (options.reach.depth ?? 2) }),
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.faults === undefined ? {} : { faults: options.faults }),
    ...(options.walks?.count === undefined ? {} : { walks: options.walks.count }),
    ...(options.walks?.seed === undefined ? {} : { seed: options.walks.seed }),
    times: scope.times.map((time) => Duration.toMillis(Duration.fromInputUnsafe(time))),
    contexts: Object.fromEntries(
      contexts.flatMap(({ context, values }): ReadonlyArray<[string, ReadonlyArray<unknown>]> =>
        values !== undefined
          ? [[context.name, values]]
          : derive
            ? []
            : [[context.name, valuesOf(context.schema, scope)]],
      ),
    ),
    ...(derive
      ? {
          contextShapes: Object.fromEntries(
            contexts.flatMap(({ context, values }) =>
              values === undefined ? [[context.name, shapeOf(context.schema.ast)]] : [],
            ),
          ),
        }
      : {}),
    aggregates: definitions.aggregates.map((aggregate) => ({
      name: aggregate.aggregateName,
      commands: aggregate.definition.commands.map(commandOf),
      state: typeOf(aggregate.definition.state?.ast),
      // A proof of one of its rules speaks for every writer, and the engine is told of each:
      // commands, decisions, rewrites and compactions.
      closed: true,
      events: (aggregate.definition.events ?? []).map((event) => ({
        name: event.name,
        input: inputOf(event.fields),
      })),
    })),
    contextTypes: Object.fromEntries(
      contexts.map(({ context }) => [context.name, typeOf(context.schema.ast)]),
    ),
    compactions: (definitions.definitions.compactions ?? []).map((compaction) => ({
      name: compaction.name,
      of: compaction.definition.of.aggregateName,
    })),
    rewrites: (definitions.definitions.rewrites ?? []).map((rewrite) => ({
      name: rewrite.name,
      of: rewrite.definition.of.aggregateName,
      delete: rewrite.definition.delete === true,
      input: inputOf(rewrite.fields ?? {}),
      ...(derive
        ? { shape: shapesOf(rewrite.fields ?? {}), fields: named(rewrite.fields ?? {}) }
        : {
            fields: Object.fromEntries(
              Object.entries(rewrite.fields ?? {})
                .filter(([key]) => key !== "_tag")
                .map(([key, schema]) => [key, scope.fields[key] ?? valuesOf(schema, scope)]),
            ),
          }),
    })),
    ...(options.rewrites === undefined ? {} : { runRewrites: options.rewrites }),
    ...(options.proofs === undefined ? {} : { proofs: options.proofs }),
    ...(options.samples === undefined ? {} : { samples: options.samples }),
    ...(options.passes === undefined ? {} : { passes: options.passes }),
    ...(options.alone === undefined ? {} : { alone: options.alone }),
    ...(options.leans === "proved" ? { leans: "proved" } : {}),
    ...(options.exact === true ? { exact: true } : {}),
    ...(options.strict === true ? { strict: true } : {}),
    ...(options.solver === undefined ? fallback() : { solver: options.solver }),
    ...(cacheOf(options.cache, kept) === undefined ? {} : { cache: cacheOf(options.cache, kept) }),
    ...(options.checker === undefined ? {} : { checker: options.checker }),
    decisions: definitions.definitions.decisions.map((decision) => ({
      name: decision.name,
      command: commandOf(decision.command),
      reads: Object.fromEntries(
        Object.entries(decision.definition.reads).map(([name, aggregate]) => [
          name,
          aggregate.aggregateName,
        ]),
      ),
    })),
    // What a view or a projection reads that is no aggregate and no view has no name here:
    // the engine leaves out one that names something it does not know.
    views: definitions.definitions.views.map((view) => ({
      name: view.viewName,
      from: view.definition.from.map(sourceName),
      own: own(view.definition),
      ...keyOf(view.definition.key),
      stateful: view.definition.state !== undefined,
      ...(view.definition.state === undefined
        ? {}
        : { state: typeOf((view.definition.state as { readonly ast?: unknown }).ast) }),
      ...(view.definition.events === undefined
        ? {}
        : { declared: view.definition.events.map((event) => event.tag) }),
    })),
    projections: definitions.definitions.projections.map((projection) => ({
      name: projection.projectionName,
      from: projection.definition.from.map(sourceName),
      own: own(projection.definition),
      ...keyOf(projection.definition.key),
      on: projection.definition.on.map((event) => event.name),
    })),
    externals: Object.fromEntries(
      (options.externals ?? []).map((system) => [
        system.name,
        Object.fromEntries(
          Object.entries(system.ops).map(([operation, shape]) => [
            operation,
            derive
              ? { success: [], errors: [] }
              : { success: answersOf(shape.success, scope), errors: answersOf(shape.error, scope) },
          ]),
        ),
      ]),
    ),
    ...(derive
      ? {
          externalShapes: Object.fromEntries(
            (options.externals ?? []).map((system) => [
              system.name,
              Object.fromEntries(
                Object.entries(system.ops).map(([operation, shape]) => [
                  operation,
                  { success: answerShape(shape.success), error: answerShape(shape.error) },
                ]),
              ),
            ]),
          ),
        }
      : {}),
    policies: definitions.definitions.policies.map((policy) => {
      const { from, key, on } = policy.definition;
      const sources = [from].flat() as ReadonlyArray<Source>;
      return {
        name: policy.policyName,
        from: sources.map(sourceName),
        // One with no key has a key for each source instance.
        ...(key === undefined ? {} : { keyed: true, own: own({ from: sources, key }) }),
        ...keyOf(key),
        on: on.map((event) => event.name),
      };
    }),
    sagas: (definitions.sagas ?? []).map((saga) => saga.sagaName),
    // A saga that takes nothing but its key can be started by an operator, under each id:
    // the engine starts one that nothing in the model does.
    ...(derive
      ? {
          startSagas: (definitions.sagas ?? [])
            .filter((saga) => Object.keys(saga.definition?.input ?? {}).length === 0)
            .map((saga) => saga.sagaName),
        }
      : {
          starts: Object.fromEntries(
            (definitions.sagas ?? [])
              .filter((saga) => Object.keys(saga.definition?.input ?? {}).length === 0)
              .map((saga) => [saga.sagaName, scope.ids]),
          ),
        }),
  };
};

/** How the engine is told to go on for any number of commands: the most it counts to. */
const ANY = 4_294_967_295;

/** Check a model natively: one request in, one report out. */
export const check = Effect.fn(function* (
  model: Model.Any,
  options: Options,
): Effect.fn.Return<Report, NativeError> {
  const named = yield* setting("SYMBOLIC_BINARY");
  const kept = yield* setting("SYMBOLIC_CACHE");
  return yield* run(model, options, named, kept);
});

/** Start the engine, hand it the request, and read its report. */
const run = (
  model: Model.Any,
  options: Options,
  named: string | undefined,
  kept: string | undefined,
): Effect.Effect<Report, NativeError> =>
  Effect.callback<Report, NativeError>((resume) => {
    const program = options.binary ?? binary(named);
    if (program === undefined || !existsSync(program))
      return resume(
        Effect.fail(
          new NativeError({
            reason:
              program === undefined
                ? `the engine has no program for ${process.platform}-${process.arch}: build one with \`cargo build --release\` in crates/ of github.com/alchemy-run/alchemy, and name it in SYMBOLIC_BINARY`
                : `${program} is not there: it is the engine's program, which SYMBOLIC_BINARY or \`binary\` names. Leave both out to use the one that is installed`,
          }),
        ),
      );
    const child = spawn(program, [], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resume(Effect.fail(new NativeError({ reason: String(error) }))));
    child.on("close", () => {
      const line = out.trim().split("\n").at(-1) ?? "";
      if (!line.startsWith("{"))
        return resume(
          Effect.fail(
            new NativeError({
              reason: `the engine stopped before it gave a report. That is a fault of the engine: report it, and change nothing in the model for it${err.trim() === "" ? "" : `\n${err.trim()}`}`,
            }),
          ),
        );
      const parsed = JSON.parse(line) as Report | { readonly failed: string };
      resume(
        "failed" in parsed
          ? Effect.fail(new NativeError({ reason: parsed.failed }))
          : Effect.succeed(parsed.depth === ANY ? { ...parsed, depth: "any" as const } : parsed),
      );
    });
    // JSON has no way to write `NaN`, a bigint or what the library makes: each is named.
    child.stdin.end(JSON.stringify(request(model, options, kept), replacer));
    return Effect.sync(() => void child.kill());
  });
