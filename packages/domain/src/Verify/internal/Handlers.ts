import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Aggregate from "../../Aggregate.ts";
import { itemsOf, revived } from "../../internal/Wire.ts";

// What the engine says of a model rests on its reading the model's code as JavaScript runs
// it. This holds that reading to the code itself: each call of a `decide` and of a rule the
// engine's search made, with what it was given and what it gave, is made again of the real
// function, in this process, and the two have to come to the same. Nothing of the engine is
// in the second call. A call that comes to something else is a fault of the engine, found
// on the model it was asked about, whatever its own tests cover.

/** A call of `decide` a search made: what it was given and what it came to. */
interface Decided {
  readonly kind: "decide";
  readonly aggregate: string;
  readonly command: { readonly _tag: string };
  readonly before: unknown;
  readonly now: number;
  readonly version: number;
  readonly recorded?: ReadonlyArray<unknown>;
  readonly rejected?: unknown;
  readonly after?: unknown;
}

/** A call of a rule an aggregate declares of itself. */
interface Ruled {
  readonly kind: "rule";
  readonly rule: string;
  readonly aggregate: string;
  readonly transition: boolean;
  readonly before: unknown;
  readonly after: unknown;
  readonly command: { readonly _tag: string };
  readonly events: ReadonlyArray<unknown>;
  readonly held: boolean;
}

export type Sample = Decided | Ruled;

export interface Report {
  /** The calls made again of the real code that came to the same. */
  readonly same: number;
  /** Each call the code makes something else of than the engine did. */
  readonly differs: ReadonlyArray<string>;
  /** The calls the code could not be made of alone, each kind once, with why. */
  readonly left: ReadonlyArray<string>;
}

interface AnAggregate {
  readonly aggregateName: string;
  readonly definition: {
    readonly state: Schema.Top;
    readonly commands: ReadonlyArray<{
      readonly tag: string;
      new (input: unknown): { readonly _tag: string };
    }>;
    readonly events?: ReadonlyArray<{
      readonly tag?: string;
      new (input: unknown): { readonly _tag: string };
    }>;
    readonly invariants?: Readonly<Record<string, (given: never) => boolean>>;
    readonly transitions?: Readonly<Record<string, (given: never) => boolean>>;
  };
}

/** A value the engine wrote, as it was: the numbers JSON has no way to write are named. */

/** Why a call is not held to the code: said once for each kind of call. */
type Held<A> = Result.Result<A, string>;

/**
 * A value as both sides are compared: its fields by name, an option and a result by their
 * tag, and nothing written where there is nothing. The engine writes `undefined` and
 * `null` alike, so the two are one here. A value of a kind the two are not compared on (a
 * date, a map) fails with what it is.
 */
const canon = (value: unknown): Held<unknown> => {
  const no = (what: string): Held<unknown> =>
    Result.fail(`it holds a value the two are not compared on: ${what}`);
  if (value === undefined || value === null) return Result.succeed(null);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return Result.succeed({ $number: "NaN" });
    if (!Number.isFinite(value))
      return Result.succeed({ $number: value > 0 ? "Infinity" : "-Infinity" });
    return Result.succeed(value === 0 ? 0 : value);
  }
  if (typeof value === "string" || typeof value === "boolean") return Result.succeed(value);
  if (typeof value === "bigint") return Result.succeed({ $bigint: value.toString() });
  if (typeof value !== "object") return no(typeof value);
  if (Array.isArray(value)) return Result.all(value.map(canon));
  // A decimal by the number it is: a state is kept through its schema, which writes a
  // decimal without the zeros after its point. What it caches of itself refers back to it.
  if (BigDecimal.isBigDecimal(value)) {
    const normal = BigDecimal.normalize(value);
    return Result.succeed({ $decimal: [normal.value.toString(), normal.scale] });
  }
  // A moment by the time it is at and its zone: what it caches of itself is not compared.
  if (DateTime.isDateTime(value)) {
    return Result.succeed({
      $moment: [
        value.epochMilliseconds,
        DateTime.isZoned(value) ? DateTime.zoneToString(value.zone) : "UTC",
      ],
    });
  }
  if (Option.isOption(value)) {
    return Option.isSome(value)
      ? Result.map(canon(value.value), (held) => ({ _tag: "Some", value: held }))
      : Result.succeed({ _tag: "None" });
  }
  if (Result.isResult(value)) {
    return Result.isSuccess(value)
      ? Result.map(canon(value.success), (held) => ({ _tag: "Success", success: held }))
      : Result.map(canon(value.failure), (held) => ({ _tag: "Failure", failure: held }));
  }
  // What is what it holds: in its order, where it has one.
  const held = itemsOf(value);
  if (held !== undefined) {
    return Result.map(Result.all(held.items.map(canon)), (items) => ({
      $items: held.ordered ? items : items.map((item) => JSON.stringify(item)).sort(),
    }));
  }
  if ("$unwritten" in value) return no(String(value.$unwritten));
  const proto = Object.getPrototypeOf(value);
  const tag = (value as { readonly _tag?: unknown })._tag;
  // A plain object, or an instance of a class of the model, which holds a tag or is a
  // schema's: anything else holds what it is some other way than in its fields.
  if (
    proto !== Object.prototype &&
    proto !== null &&
    typeof tag !== "string" &&
    !Schema.isSchema(value.constructor)
  ) {
    return no(String(proto?.constructor?.name ?? "?"));
  }
  return Result.map(
    Result.all(
      Object.entries(value).map(([name, held]) =>
        Result.map(canon(held), (made) => [name, made] as const),
      ),
    ),
    (fields) =>
      Object.fromEntries(
        [
          ...fields,
          ...(typeof tag === "string" && !fields.some(([name]) => name === "_tag")
            ? [["_tag", tag] as const]
            : []),
        ]
          .filter(([, held]) => held !== null)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
      ),
  );
};

const written = (value: unknown): Held<string> =>
  Result.map(canon(value), (held) => JSON.stringify(held));

/** Whether a value the engine wrote holds something the library makes, or a bigint. */
const made = (held: unknown): boolean => {
  if (Array.isArray(held)) return held.some(made);
  if (held === null || typeof held !== "object") return false;
  if ("$library" in held || "$bigint" in held) return true;
  return Object.values(held).some(made);
};

/** What a sample is, in a few words: for telling its kind, and for saying it. */
const named = (sample: Sample): string =>
  sample.kind === "decide" ? `${sample.aggregate}.decide ${sample.command._tag}` : `${sample.rule}`;

/** What the model's own code does, where it runs: it may throw, which is said. */
const ran = <A>(what: string, run: () => A): Held<A> =>
  Result.try({
    try: run,
    catch: (error) =>
      `${what} throws: ${String((error as { readonly message?: unknown })?.message ?? error)
        .replaceAll("\n", " ")
        .slice(0, 200)}`,
  });

/** One call made again of the code: the same, or how the two differ. */
const again = (aggregate: AnAggregate, sample: Sample): Held<string | undefined> => {
  const codec = Schema.toCodecJson(aggregate.definition.state as never) as never;
  const refused = (what: string) => () => `${what} is not what its schema allows`;
  const is = Schema.is(aggregate.definition.state as never) as (value: unknown) => boolean;
  // The engine holds what the library makes (a decimal, a duration) as the code does, which
  // a store writes down another way (a decimal as its text): a state holding one is read as
  // it is, and its schema still says whether it is one.
  const read = (what: string, held: unknown): Held<unknown> => {
    const given = revived(held);
    const decoded = Schema.decodeUnknownResult(codec)(given) as Result.Result<unknown, unknown>;
    if (Result.isSuccess(decoded)) return Result.succeed(decoded.success);
    return made(held) && is(given) ? Result.succeed(given) : Result.fail(refused(what)());
  };
  const commandOf = (command: { readonly _tag: string }): Held<{ readonly _tag: string }> => {
    const cls = aggregate.definition.commands.find((one) => one.tag === command._tag);
    if (cls === undefined) return Result.fail(`the aggregate has no command ${command._tag}`);
    const { _tag: _, ...input } = revived(command) as { readonly _tag: string };
    return Result.mapError(
      ran("the command", () => new cls(input)),
      refused("the command"),
    );
  };
  return Result.gen(function* () {
    if (sample.kind === "decide") {
      const before = yield* read("the state before", sample.before);
      const command = yield* commandOf(sample.command);
      const made = yield* ran("the handler", () =>
        Aggregate.predict(aggregate as never, before, command, {
          now: DateTime.makeUnsafe(sample.now),
          version: sample.version,
        }),
      );
      if (made._tag === "Unpredictable") {
        return yield* Result.fail(
          "the code does not decide it alone: it reads a context, waits, or dies",
        );
      }
      const engine =
        sample.rejected !== undefined
          ? `rejects with ${yield* written(revived(sample.rejected))}`
          : `records ${yield* written(revived(sample.recorded ?? []))} and leaves ${yield* written(revived(sample.after))}`;
      // A platform writes the state down through its schema and reads it back.
      const code =
        made._tag === "Rejected"
          ? `rejects with ${yield* written(made.rejection)}`
          : `records ${yield* written(made.events)} and leaves ${yield* written(
              yield* read(
                "the state after",
                yield* Result.mapError(
                  Schema.encodeUnknownResult(codec)(made.state) as Result.Result<unknown, unknown>,
                  refused("the state after"),
                ),
              ),
            )}`;
      return engine === code
        ? undefined
        : `given ${yield* written(revived(sample.command))} on ${yield* written(revived(sample.before))}: the code ${code}, and the engine read it as ${engine}`;
    }
    const rules = sample.transition
      ? aggregate.definition.transitions
      : aggregate.definition.invariants;
    const rule = rules?.[sample.rule.slice(sample.aggregate.length + 1)];
    if (rule === undefined) {
      return yield* Result.fail("the model declares no rule of that name on the aggregate");
    }
    const after = yield* read("the state after", sample.after);
    const given = sample.transition
      ? {
          before: yield* read("the state before", sample.before),
          after,
          command: yield* commandOf(sample.command),
          events: yield* Result.all(
            sample.events.map((event) => {
              const { _tag, ...input } = revived(event) as { readonly _tag: string };
              const cls = aggregate.definition.events?.find(
                (one) => (one.tag ?? (one as { readonly name?: string }).name) === _tag,
              );
              return cls === undefined
                ? Result.fail(`the aggregate has no event ${_tag}`)
                : ran("the event", () => new cls(input));
            }),
          ),
        }
      : after;
    const held = yield* ran("the rule", () => Boolean(rule(given as never)));
    return held === sample.held
      ? undefined
      : `on ${yield* written(revived(sample.after))}: the code says ${held}, and the engine read it as ${sample.held}`;
  });
};

/**
 * Make each call the engine wrote down again of the model's own code, and say where the
 * two come to something else.
 */
export const check = (model: unknown, samples: ReadonlyArray<Sample>): Report => {
  const aggregates = new Map(
    ((model as { readonly aggregates: ReadonlyArray<AnAggregate> }).aggregates ?? []).map(
      (aggregate) => [aggregate.aggregateName, aggregate],
    ),
  );
  let same = 0;
  const differs: Array<string> = [];
  const left = new Map<string, string>();
  for (const sample of samples) {
    const aggregate = aggregates.get(sample.aggregate);
    const name = named(sample);
    if (aggregate === undefined) {
      left.set(name, `${sample.aggregate} is not an aggregate of the model`);
      continue;
    }
    const made = again(aggregate, sample);
    if (Result.isFailure(made)) left.set(name, made.failure);
    else if (made.success === undefined) same++;
    else differs.push(`${name}, ${made.success}`);
  }
  return {
    same,
    differs,
    left: [...left].map(([name, why]) => `${name}: ${why}`),
  };
};
