import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
/**
 * Checks a model with the native engine in `crates/formal-effect`.
 *
 * TypeScript does one thing: it says what only the loaded model knows, and
 * starts the engine with it. Which commands callers can send comes from the
 * Apis, and the values worth trying for each field from the schemas. The
 * engine reads the code from the model's file itself, runs it, and gives one
 * report back. Nothing passes between the two while it runs.
 */
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import type * as Api from "./Api.ts";
import type * as Model from "./Model.ts";

/** The values a search tries for the fields of the commands it sends. */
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

export interface Options {
  /** The file the model is declared in. */
  readonly source: URL | string;
  /** The Apis callers reach the model through. */
  readonly apis: ReadonlyArray<Api.Any>;
  /**
   * The most commands callers send in a sequence. `"any"` goes on until no
   * sequence leaves a model that was not reached before: what it reports then
   * holds for any number of commands, on the scope's values. A model that
   * counts or adds never runs out of new ones, and stops at `limit`.
   * @default 2
   */
  readonly depth?: number | "any";
  readonly scope?: Scope;
  /**
   * The request contexts a caller's command is sent with, each by the name of
   * its class: every value of every one is tried with every command.
   */
  readonly contexts?: Readonly<Record<string, ReadonlyArray<unknown>>>;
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
  readonly engine?: "explicit" | "walk" | (string & {});
  /**
   * For `walk`: how many sequences to run, and the seed they are picked from.
   * The same seed picks the same sequences.
   * @default { count: 1000, seed: 0 }
   */
  readonly walks?: { readonly count?: number; readonly seed?: number };
  /**
   * The most models to reach before giving up. Each one waiting to be gone on
   * from is held in memory, about two kilobytes of it on the example bank.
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
  /** The engine's program: the one built in this repository, left out. */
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
   * `broken`, with a sequence that breaks it, or `checked`. A `sometimes`
   * rule is `reached`, with a sequence that makes it true, or `unreached` in
   * as many commands as were searched.
   */
  readonly standing: "broken" | "checked" | "reached" | "unreached";
  readonly trace?: ReadonlyArray<string>;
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
}

/** The engine could not be started, or could not read the model. */
export class NativeError extends Data.TaggedError("NativeError")<{ readonly reason: string }> {}

/** What a view or a projection reads: an aggregate, or a view. */
interface Source {
  readonly aggregateName?: string;
  readonly viewName?: string;
  readonly definition?: { readonly key?: Keyed };
}

/** What keys a view or a projection: an aggregate, or a schema of values. */
interface Keyed {
  readonly aggregateName?: string;
}

interface Named {
  readonly name: string;
  readonly tag: string;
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

/** What an operation can answer: a schema, or a record of one for each field. */
const answersOf = (shape: unknown, scope: Required<Scope>): ReadonlyArray<Sample> => {
  if (shape === undefined) return [];
  if ((shape as { readonly ast?: unknown }).ast !== undefined) return valuesOf(shape, scope);
  let made: ReadonlyArray<{ readonly [key: string]: Sample }> = [{}];
  for (const [key, schema] of Object.entries(shape as Readonly<Record<string, unknown>>)) {
    const values = valuesOf(schema, scope);
    made = made
      .flatMap((record) => values.map((value) => ({ ...record, [key]: value })))
      .slice(0, MOST);
  }
  return made;
};

const built = (): string =>
  fileURLToPath(new URL("../../../crates/target/release/formal-effect", import.meta.url));

/** What the engine is started with: see `crates/formal-effect/src/model.rs`. */
export const request = (model: Model.Any, options: Options) => {
  const scope: Required<Scope> = {
    ids: options.scope?.ids ?? ["a", "b"],
    numbers: options.scope?.numbers ?? [0, 1, 2],
    fields: options.scope?.fields ?? {},
    times: options.scope?.times ?? ["0 millis", "1 day"],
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
          readonly from: { readonly aggregateName?: string; readonly viewName?: string };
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
      readonly definition: { readonly commands: ReadonlyArray<Named> };
    }>;
    readonly sagas?: ReadonlyArray<{ readonly sagaName: string }>;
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
  const commandOf = (command: Named) => ({
    name: command.name,
    caller: callers.has(command.tag),
    fields: Object.fromEntries(
      Object.entries(command.fields)
        .filter(([key]) => key !== "_tag")
        .map(([key, schema]) => [key, scope.fields[key] ?? valuesOf(schema, scope)]),
    ),
  });
  return {
    source: typeof options.source === "string" ? options.source : fileURLToPath(options.source),
    model: definitions.modelName,
    depth: options.depth === "any" ? ANY : (options.depth ?? 2),
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.faults === undefined ? {} : { faults: options.faults }),
    ...(options.walks?.count === undefined ? {} : { walks: options.walks.count }),
    ...(options.walks?.seed === undefined ? {} : { seed: options.walks.seed }),
    times: scope.times.map((time) => Duration.toMillis(Duration.fromInputUnsafe(time))),
    ...(options.contexts === undefined ? {} : { contexts: options.contexts }),
    aggregates: definitions.aggregates.map((aggregate) => ({
      name: aggregate.aggregateName,
      commands: aggregate.definition.commands.map(commandOf),
    })),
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
            { success: answersOf(shape.success, scope), errors: answersOf(shape.error, scope) },
          ]),
        ),
      ]),
    ),
    policies: definitions.definitions.policies.flatMap((policy) => {
      const from = policy.definition.from.aggregateName ?? policy.definition.from.viewName;
      return from === undefined
        ? []
        : [
            {
              name: policy.policyName,
              from,
              on: policy.definition.on.map((event) => event.name),
            },
          ];
    }),
    sagas: (definitions.sagas ?? []).map((saga) => saga.sagaName),
  };
};

/** How the engine is told to go on for any number of commands: the most it counts to. */
const ANY = 4_294_967_295;

/** Check a model natively: one request in, one report out. */
export const check = (model: Model.Any, options: Options): Effect.Effect<Report, NativeError> =>
  Effect.callback<Report, NativeError>((resume) => {
    const binary = options.binary ?? built();
    if (!existsSync(binary))
      return resume(
        Effect.fail(
          new NativeError({
            reason: `${binary} is not built: run \`cargo build --release\` in crates/`,
          }),
        ),
      );
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resume(Effect.fail(new NativeError({ reason: String(error) }))));
    child.on("close", () => {
      const line = out.trim().split("\n").at(-1) ?? "";
      if (!line.startsWith("{"))
        return resume(Effect.fail(new NativeError({ reason: err.trim() || "it gave no report" })));
      const parsed = JSON.parse(line) as Report | { readonly failed: string };
      resume(
        "failed" in parsed
          ? Effect.fail(new NativeError({ reason: parsed.failed }))
          : Effect.succeed(parsed.depth === ANY ? { ...parsed, depth: "any" as const } : parsed),
      );
    });
    child.stdin.end(JSON.stringify(request(model, options)));
    return Effect.sync(() => void child.kill());
  });
