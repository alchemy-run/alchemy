import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Brands from "../Brands.ts";
import * as Compare from "../Compare.ts";
import type { Kit, Model, Models } from "../Kit.ts";
import { arr, native, tagOf, wrongArguments } from "../Kit.ts";
import * as Known from "../Known.ts";
import * as Symbolic from "../Symbolic.ts";
import type { Eval, Site, V } from "../Value.ts";
import * as Value from "../Value.ts";

/** The key the library marks a `SchemaError` with. */
const ERROR = "~effect/Schema/SchemaError";

/** The classes of `effect/SchemaIssue`, each an issue the code may make with `new`. */
export const ISSUES: ReadonlySet<string> = new Set([
  "AnyOf",
  "Composite",
  "Encoding",
  "Filter",
  "Forbidden",
  "InvalidType",
  "InvalidValue",
  "MissingKey",
  "OneOf",
  "Pointer",
  "UnexpectedKey",
]);

/**
 * A schema used inside a handler: `Schema.is`, and the decodes and encodes.
 * A schema that only checks a value is read as the formula the prover has
 * for an input of it: the value passes where the formula holds. Decoding
 * gives the value back, less the fields the schema does not name. A schema
 * that changes the value it reads, or has a check the prover does not read,
 * is reported.
 */
export const make = (kit: Kit) => {
  const { host } = kit;

  const schemaOf = (v: V | undefined): unknown =>
    v?._tag === "Opaque"
      ? Known.schemas.get(v)
      : v?._tag === "Host"
        ? v.value
        : v?._tag === "Lib"
          ? Known.schemaOf(v.module, v.path)
          : undefined;

  /** The schema, when it is one the prover reads all of and that gives back the value it is given. */
  const read = (
    name: string,
    given: V | undefined,
    site: Site,
    known: unknown = schemaOf(given),
  ): Eval<SchemaAST.AST> => {
    const schema = known;
    if (!Schema.isSchema(schema)) return wrongArguments(site, name);
    const ast = schema.ast;
    if (SchemaAST.toEncoded(ast) !== ast || SchemaAST.toType(ast) !== ast)
      return Effect.fail(
        Value.notTranslated(site, `calls ${name} with a schema that changes the value it reads`),
      );
    return Symbolic.exact(ast)
      ? Effect.succeed(ast)
      : Effect.fail(
          Value.notTranslated(site, `calls ${name} with a schema the prover does not read in full`),
        );
  };

  /** Whether every part of a value is one the prover sees. */
  const visible = (value: V): boolean => {
    if (value._tag === "Opaque" || value._tag === "Applied" || value._tag === "Host") return false;
    if (value._tag === "Arr") return value.items.every(visible);
    if (value._tag === "Obj") return Object.values(value.fields).every(visible);
    return true;
  };

  /** Whether the value is one the schema allows, on this path. */
  const passes = (name: string, value: V, ast: SchemaAST.AST, site: Site): Eval<boolean> =>
    visible(value)
      ? host.decide(Compare.fromTruth(Symbolic.fits(value, ast, host.current.run)), site)
      : Effect.fail(Value.notTranslated(site, `calls ${name} on a value the prover cannot see`));

  /** What decoding gives of a value that fits: the value, less the fields the schema does not name. */
  const kept = (value: V, ast: SchemaAST.AST, site: Site): Eval<V> =>
    Effect.gen(function* () {
      const run = host.current.run;
      switch (ast._tag) {
        case "Objects": {
          if (value._tag !== "Obj" || value.brand) return value;
          const fields: Record<string, V> = {};
          for (const property of ast.propertySignatures) {
            const key = String(property.name);
            const field = value.fields[key];
            if (field === undefined) continue;
            // A library function is given every field chosen: none is left for later.
            fields[key] = yield* kept(field, property.type, site);
          }
          return Value.obj(fields);
        }
        case "Arrays": {
          // The prover reads only an array of one kind of item, and a value that fits it is one.
          const member = ast.rest[0]!;
          const list = (value._tag === "List" ? Symbolic.force(value, run) : value) as V & {
            readonly _tag: "Arr";
          };
          const items: Array<V> = [];
          for (const item of list.items) items.push(yield* kept(item, member, site));
          return arr(items);
        }
        case "Union": {
          // The first member the value fits is the one that decodes it.
          for (const member of ast.types)
            if (yield* host.decide(Compare.fromTruth(Symbolic.fits(value, member, run)), site))
              return yield* kept(value, member, site);
          return value;
        }
        // An `Option` is a schema that changes the value it reads: `read` turns it down before this.
        default:
          return value;
      }
    });

  const schemaError = (): V =>
    Value.obj({
      [ERROR]: Value.str(ERROR),
      _tag: Value.str("SchemaError"),
      issue: { _tag: "Opaque", what: "the issue of a SchemaError" },
    });

  const defect = (): Eval<never> =>
    Effect.fail(new Value.Rejected({ rejection: schemaError(), defect: true }));

  /** A function of a schema that gives a function of a value: `Schema.is(Ticket)(input)`. */
  const over =
    (
      name: string,
      body: (fits: boolean, value: V, ast: SchemaAST.AST, site: Site) => Eval<V>,
    ): Model =>
    ([given], site) =>
      Effect.map(read(name, given, site), (ast) =>
        native(name, ([value, options], at) =>
          // What a caller asks of the decoding, such as an error for a field too many, is not read.
          options !== undefined && options._tag !== "Undef"
            ? wrongArguments(at, name)
            : Effect.flatMap(passes(name, value ?? Value.undef, ast, at), (fits) =>
                body(fits, value ?? Value.undef, ast, at),
              ),
        ),
      );

  const success = (value: V): V => Value.obj({ _tag: Value.str("Success"), value });
  const failure = (error: V): V =>
    Value.obj({
      _tag: Value.str("Failure"),
      cause: Value.obj({ reasons: arr([Value.obj({ _tag: Value.str("Fail"), error })]) }),
    });

  const forms = (name: string): Models => ({
    [`effect/Schema:${name}Sync`]: over(`Schema.${name}Sync`, (fits, value, ast, site) =>
      fits ? kept(value, ast, site) : defect(),
    ),
    [`effect/Schema:${name}Option`]: over(`Schema.${name}Option`, (fits, value, ast, site) =>
      fits ? Effect.map(kept(value, ast, site), Value.some) : Effect.succeed(Value.none),
    ),
    [`effect/Schema:${name}Result`]: over(`Schema.${name}Result`, (fits, value, ast, site) =>
      fits
        ? Effect.map(kept(value, ast, site), Brands.success)
        : Effect.succeed(Brands.failure(schemaError())),
    ),
    [`effect/Schema:${name}Exit`]: over(`Schema.${name}Exit`, (fits, value, ast, site) =>
      fits ? Effect.map(kept(value, ast, site), success) : Effect.succeed(failure(schemaError())),
    ),
    [`effect/Schema:${name}Effect`]: over(`Schema.${name}Effect`, (fits, value, ast, site) =>
      Effect.succeed<V>({
        _tag: "Effect",
        run: fits
          ? kept(value, ast, site)
          : Effect.fail(new Value.Rejected({ rejection: schemaError() })),
      }),
    ),
  });

  const models: Record<string, Model> = {
    "effect/Schema:is": over("Schema.is", (fits) => Effect.succeed(Value.bool(fits))),
    // The schema and the value together: it throws where the value does not pass.
    "effect/Schema:asserts": ([given, value], site) =>
      Effect.flatMap(read("Schema.asserts", given, site), (ast) =>
        Effect.flatMap(passes("Schema.asserts", value ?? Value.undef, ast, site), (fits) =>
          fits ? Effect.succeed(Value.undef) : defect(),
        ),
      ),
    "effect/Schema:isSchemaError": ([value], site) =>
      value === undefined
        ? wrongArguments(site, "Schema.isSchemaError")
        : Effect.succeed(
            Value.bool(
              value?._tag === "Obj" &&
                tagOf(value) === "SchemaError" &&
                value.fields[ERROR] !== undefined,
            ),
          ),
    ...forms("decodeUnknown"),
    ...forms("decode"),
    ...forms("encodeUnknown"),
    ...forms("encode"),
  };

  // A Prism of the checks of a schema: the focus is the value itself, where every check holds.
  const BASES: Readonly<Record<string, Schema.Top>> = {
    number: Schema.Number,
    string: Schema.String,
    bigint: Schema.BigInt,
  };
  /** The step of `Optic.fromChecks(...checks)`, and of `optic.check(...checks)` by the name it is called. */
  const checked =
    (name: string) =>
    (checks: ReadonlyArray<V>, site: Site): Eval<Value.OpticStep> => {
      const real = checks.map(schemaOf);
      if (real.length === 0 || real.some((check) => check !== undefined && Schema.isSchema(check)))
        return wrongArguments(site, name);
      if (real.some((check) => check === undefined))
        return Effect.fail(
          Value.notTranslated(site, `calls ${name} with a check of values the prover cannot see`),
        );
      const step: Value.OpticStep = {
        kind: "Prism",
        get: (source, at) => {
          const kind = host.kind(source);
          const base = kind === undefined ? undefined : BASES[kind];
          if (!base)
            return Effect.fail(
              Value.notTranslated(
                at,
                `checks a value with ${name} that the prover reads no checks of`,
              ),
            );
          const schema = (
            base as { check: (...given: ReadonlyArray<unknown>) => Schema.Top }
          ).check(...real);
          return Effect.flatMap(read(name, undefined, at, schema), (ast) =>
            Effect.map(passes(name, source, ast, at), (holds) =>
              holds ? { ok: true as const, value: source } : { ok: false as const },
            ),
          );
        },
        set: (value) => Effect.succeed({ ok: true, value }),
      };
      return Effect.succeed(step);
    };
  const fromChecks = checked("Optic.fromChecks");
  models["effect/Optic:fromChecks"] = (checks, site) =>
    Effect.map(fromChecks(checks, site), (step): V => ({ _tag: "Optic", path: [step] }));

  // `new SchemaIssue.MissingKey(...)`: the failure a Prism or an Optional the code writes
  // gives where it finds nothing. The prover does not look inside it.
  for (const name of ISSUES)
    models[`effect/SchemaIssue:${name}`] = () =>
      Effect.succeed<V>({ _tag: "Opaque", what: `a SchemaIssue.${name}` });

  /**
   * `Schema.toIso(Class)`: an Iso from an instance of a class of
   * `effect/Schema` to its fields, as a plain record, and back to a new
   * instance, which the class's schema checks. For a schema that holds no
   * class and gives back the value it is given, the value itself.
   */
  models["effect/Schema:toIso"] = ([given], site) => {
    const schema = schemaOf(given);
    if (!Schema.isSchema(schema)) return wrongArguments(site, "Schema.toIso");
    const instance = Symbolic.classOf(schema.ast);
    if (!instance)
      return Effect.map(read("Schema.toIso", given, site), (): V => ({
        _tag: "Optic",
        path: [
          {
            kind: "Iso",
            get: (source) => Effect.succeed({ ok: true, value: source }),
            set: (value) => Effect.succeed({ ok: true, value }),
          },
        ],
      }));
    const brand = Value.dataBrand(instance.cls);
    const step: Value.OpticStep = {
      kind: "Iso",
      get: (source, at) =>
        source._tag === "Obj" && source.brand === brand
          ? Effect.succeed({ ok: true, value: Value.obj(source.fields) })
          : Effect.fail(
              Value.notTranslated(
                at,
                `reads Schema.toIso of a value that is not a ${instance.cls.name}`,
              ),
            ),
      set: (value, _, at) =>
        value._tag === "Obj" && !value.brand
          ? Effect.flatMap(passes("Schema.toIso", value, instance.fields, at), (fits) =>
              fits ? Effect.succeed({ ok: true, value: Value.obj(value.fields, brand) }) : defect(),
            )
          : Effect.fail(
              Value.notTranslated(
                at,
                `makes a ${instance.cls.name} with Schema.toIso of a value that is not a record`,
              ),
            ),
    };
    return Effect.succeed<V>({ _tag: "Optic", path: [step] });
  };

  return { models, checked: checked("optic.check") };
};
