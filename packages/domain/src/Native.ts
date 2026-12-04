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
}

export interface Options {
  /** The file the model is declared in. */
  readonly source: URL | string;
  /** The Apis callers reach the model through. */
  readonly apis: ReadonlyArray<Api.Any>;
  /**
   * The most commands callers send in a sequence.
   * @default 2
   */
  readonly depth?: number;
  readonly scope?: Scope;
  /**
   * The request contexts a caller's command is sent with, each by the name of
   * its class: every value of every one is tried with every command.
   */
  readonly contexts?: Readonly<Record<string, ReadonlyArray<unknown>>>;
  /** The engine to run, by name: the fastest that can run the model, left out. */
  readonly engine?: string;
  /** The most models to reach before giving up. */
  readonly limit?: number;
  /** The engine's program: the one built in this repository, left out. */
  readonly binary?: string;
}

export interface Rule {
  readonly name: string;
  /** `broken`, with the shortest sequence that breaks it, or `checked`. */
  readonly standing: "broken" | "checked";
  readonly trace?: ReadonlyArray<string>;
}

export interface Report {
  readonly engine: string;
  readonly depth: number;
  readonly millis: number;
  /** The models reached, each counted once. */
  readonly states: number;
  /** The ones with nothing left to react: where the rules were looked at. */
  readonly settled: number;
  readonly transitions: number;
  /** Every model within the depth was reached. */
  readonly complete: boolean;
  readonly rules: ReadonlyArray<Rule>;
  /** Code the engine did not run: the report says nothing of it. */
  readonly unread?: ReadonlyArray<string>;
}

/** The engine could not be started, or could not read the model. */
export class NativeError extends Data.TaggedError("NativeError")<{ readonly reason: string }> {}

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

const built = (): string =>
  fileURLToPath(new URL("../../../crates/target/release/formal-effect", import.meta.url));

/** What the engine is started with: see `crates/formal-effect/src/model.rs`. */
export const request = (model: Model.Any, options: Options) => {
  const scope: Required<Scope> = {
    ids: options.scope?.ids ?? ["a", "b"],
    numbers: options.scope?.numbers ?? [0, 1, 2],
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
          readonly from: { readonly aggregateName?: string };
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
  return {
    source: typeof options.source === "string" ? options.source : fileURLToPath(options.source),
    model: definitions.modelName,
    depth: options.depth ?? 2,
    ...(options.engine === undefined ? {} : { engine: options.engine }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.contexts === undefined ? {} : { contexts: options.contexts }),
    aggregates: definitions.aggregates.map((aggregate) => ({
      name: aggregate.aggregateName,
      commands: aggregate.definition.commands.map((command) => ({
        name: command.name,
        caller: callers.has(command.tag),
        fields: Object.fromEntries(
          Object.entries(command.fields)
            .filter(([key]) => key !== "_tag")
            .map(([key, schema]) => [key, valuesOf(schema, scope)]),
        ),
      })),
    })),
    policies: definitions.definitions.policies.flatMap((policy) =>
      policy.definition.from.aggregateName === undefined
        ? []
        : [
            {
              name: policy.policyName,
              from: policy.definition.from.aggregateName,
              on: policy.definition.on.map((event) => event.name),
            },
          ],
    ),
    sagas: (definitions.sagas ?? []).map((saga) => saga.sagaName),
  };
};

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
          : Effect.succeed(parsed),
      );
    });
    child.stdin.end(JSON.stringify(request(model, options)));
    return Effect.sync(() => void child.kill());
  });
