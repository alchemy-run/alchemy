import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as EffectBigDecimal from "effect/BigDecimal";
import * as EffectDateTime from "effect/DateTime";
import * as EffectMatch from "effect/Match";
import * as EffectNumber from "effect/Number";
import * as EffectOption from "effect/Option";
import * as EffectPredicate from "effect/Predicate";
import * as EffectResult from "effect/Result";

// The engine reads a few functions of `effect` from a contract (`crates/symbolic/contracts`):
// what each one means, written for the prover. A contract is held to effect here: each of its
// functions is called on every combination of a few values chosen for their edges, both ways a
// function of two arguments can be called, and has to give what effect itself gives.

const here = path.dirname(fileURLToPath(import.meta.url));
const contracts = path.join(here, "../../../crates/symbolic/contracts");
// A contract imports from `effect/<Module>`, which resolves from this package: it is read
// from a copy here.
const copies = path.join(here, ".contracts");

beforeAll(() => {
  fs.rmSync(copies, { recursive: true, force: true });
  fs.mkdirSync(copies, { recursive: true });
  for (const file of fs.readdirSync(contracts))
    fs.copyFileSync(path.join(contracts, file), path.join(copies, file));
});
afterAll(() => fs.rmSync(copies, { recursive: true, force: true }));

const load = (module: string) =>
  import(path.join(copies, `${module}.ts`)) as Promise<Record<string, unknown>>;

/**
 * A value as two of them are compared: an option by its tag, a number by `Object.is`, and a
 * decimal by its digits and its scale.
 */
const canon = (value: unknown): unknown => {
  if (typeof value === "bigint") return `${value}n`;
  if (EffectBigDecimal.isBigDecimal(value)) return { value: `${value.value}n`, scale: value.scale };
  if (typeof value === "number")
    return Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : value;
  if (Array.isArray(value)) return value.map(canon);
  if (value !== null && typeof value === "object") {
    const tag = (value as { readonly _tag?: unknown })._tag;
    if (tag === "None") return { _tag: "None" };
    if (tag === "Some")
      return { _tag: "Some", value: canon((value as { readonly value: unknown }).value) };
    if (tag === "Success")
      return { _tag: "Success", success: canon((value as { readonly success: unknown }).success) };
    if (tag === "Failure")
      return { _tag: "Failure", failure: canon((value as { readonly failure: unknown }).failure) };
    return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, canon(held)]));
  }
  return value;
};

/** What a call came to: a value, or the kind of error it threw. */
const ran = (call: () => unknown) => {
  try {
    return { value: canon(call()) };
  } catch (error) {
    return { threw: error instanceof Error ? error.name : String(error) };
  }
};

/** Every list of arguments, one from each pool. */
const product = (
  pools: ReadonlyArray<ReadonlyArray<unknown>>,
): ReadonlyArray<ReadonlyArray<unknown>> =>
  pools.reduce<ReadonlyArray<ReadonlyArray<unknown>>>(
    (lists, pool) => lists.flatMap((list) => pool.map((value) => [...list, value])),
    [[]],
  );

/**
 * Hold each named function of a contract to effect's, on every list of arguments the pools
 * make. A function of two arguments is called with both, and with the first last.
 */
const holds = async (
  module: string,
  theirs: Record<string, unknown>,
  functions: Readonly<Record<string, ReadonlyArray<ReadonlyArray<unknown>>>>,
) => {
  const ours = await load(module);
  const wrong: Array<string> = [];
  for (const [name, pools] of Object.entries(functions)) {
    const mine = ours[name] as (...args: ReadonlyArray<unknown>) => unknown;
    const real = theirs[name] as (...args: ReadonlyArray<unknown>) => unknown;
    expect(typeof mine, `contracts/${module}.ts writes ${name}`).toBe("function");
    for (const args of product(pools)) {
      const calls: Array<readonly [string, () => unknown, () => unknown]> = [
        [`${name}(…)`, () => mine(...args), () => real(...args)],
      ];
      if (args.length === 2) {
        calls.push([
          `${name}(second)(first)`,
          () => (mine(args[1]) as (first: unknown) => unknown)(args[0]),
          () => (real(args[1]) as (first: unknown) => unknown)(args[0]),
        ]);
      }
      for (const [form, ofMine, ofTheirs] of calls) {
        const a = ran(ofMine);
        const b = ran(ofTheirs);
        if (JSON.stringify(a) !== JSON.stringify(b)) {
          wrong.push(
            `${module}.${form} on ${JSON.stringify(canon(args))}: ${JSON.stringify(a)}, effect ${JSON.stringify(b)}`,
          );
        }
      }
    }
  }
  return wrong;
};

const numbers = [
  0,
  -0,
  1,
  -1,
  2.5,
  10,
  11,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];
const values = [0, -0, 1, Number.NaN, "", "a", null, undefined, false, [1], { a: 1 }];
const results = [
  ...values.map((value) => EffectResult.succeed(value)),
  ...values.map((value) => EffectResult.fail(value)),
  EffectResult.succeed(EffectResult.fail(1)),
];
const decimal = EffectBigDecimal.make;
/** Nothing at two scales, the same number at two, below nothing, past a number, and a scale below nothing. */
const decimals = [
  decimal(0n, 0),
  decimal(0n, 3),
  decimal(1n, 0),
  decimal(10n, 1),
  decimal(-5n, 1),
  decimal(15n, 1),
  decimal(1n, -2),
  decimal(123456789012345678901234567890n, 20),
  // Scales too far apart to align, and far apart enough to be compared by their digits.
  decimal(1n, -20_001),
  decimal(-3n, 20_001),
  decimal(7n, 150),
];
/** And what is no decimal, as effect's own functions are given in the engine's tests. */
const notDecimals = ["", 1, {}, [1, 2], null];
const ranges = [
  { minimum: decimal(0n, 0), maximum: decimal(10n, 0) },
  { minimum: decimal(10n, 1), maximum: decimal(15n, 1) },
  { minimum: decimal(1n, 0), maximum: decimal(0n, 0) },
];
const options = [
  EffectOption.none(),
  ...values.map((value) => EffectOption.some(value)),
  EffectOption.some(EffectOption.some(1)),
  EffectOption.some(EffectOption.none()),
];

it("each function of a contract gives what effect gives, on every value at an edge", async () => {
  const wrong = [
    ...(await holds("Option", EffectOption as unknown as Record<string, unknown>, {
      none: [],
      some: [values],
      isNone: [options],
      isSome: [options],
      fromNullishOr: [values],
      match: [options, [{ onNone: () => "none", onSome: (value: unknown) => [value] }]],
      getOrElse: [options, [() => "else", () => undefined]],
      getOrNull: [options],
      getOrUndefined: [options],
      map: [options, [(value: unknown) => value, (value: unknown) => [value], () => undefined]],
      flatMap: [
        options,
        [
          () => EffectOption.none(),
          (value: unknown) => EffectOption.some(value),
          (value: unknown) => EffectOption.some([value]),
        ],
      ],
      filter: [options, [() => true, () => false, (value: unknown) => Boolean(value)]],
    })),
    ...(await holds("Result", EffectResult as unknown as Record<string, unknown>, {
      succeed: [values],
      fail: [values],
      isSuccess: [results],
      isFailure: [results],
      fromNullishOr: [values, [(value: unknown) => ["nullish", value]]],
      getSuccess: [results],
      getFailure: [results],
      match: [
        results,
        [
          {
            onFailure: (value: unknown) => ["failure", value],
            onSuccess: (value: unknown) => ["success", value],
          },
        ],
      ],
      mapBoth: [
        results,
        [
          {
            onFailure: (value: unknown) => ["failure", value],
            onSuccess: (value: unknown) => ["success", value],
          },
        ],
      ],
      mapError: [results, [(value: unknown) => [value], () => undefined]],
      map: [results, [(value: unknown) => [value], () => undefined]],
      flatMap: [
        results,
        [
          (value: unknown) => EffectResult.succeed([value]),
          (value: unknown) => EffectResult.fail([value]),
        ],
      ],
      orElse: [
        results,
        [
          (value: unknown) => EffectResult.succeed([value]),
          (value: unknown) => EffectResult.fail([value]),
        ],
      ],
      getOrElse: [results, [(value: unknown) => ["else", value]]],
      getOrNull: [results],
      getOrUndefined: [results],
      merge: [results],
      flip: [results],
    })),
    ...(await holds("DateTime", EffectDateTime as unknown as Record<string, unknown>, {
      toEpochMillis: [
        [
          EffectDateTime.makeUnsafe(0),
          EffectDateTime.makeUnsafe(-1),
          EffectDateTime.makeUnsafe(1500),
          EffectDateTime.makeUnsafe("2024-02-29T12:00:00.000Z"),
          EffectDateTime.makeZonedUnsafe(1500, {
            timeZone: EffectDateTime.zoneMakeOffset(3600000),
          }),
        ],
      ],
    })),
    ...(await holds("BigDecimal", EffectBigDecimal as unknown as Record<string, unknown>, {
      ...Object.fromEntries(
        ["negate", "abs", "sign", "isZero", "isNegative", "isPositive"].map((name) => [
          name,
          [decimals],
        ]),
      ),
      // Arithmetic is held on decimals: of anything else, both throw, each its own way.
      ...Object.fromEntries(
        ["sum", "subtract", "multiply"].map((name) => [name, [decimals, decimals]]),
      ),
      ...Object.fromEntries(
        [
          "Order",
          "Equivalence",
          "equals",
          "isLessThan",
          "isLessThanOrEqualTo",
          "isGreaterThan",
          "isGreaterThanOrEqualTo",
          "min",
          "max",
        ].map((name) => [
          name,
          [
            [...decimals, ...notDecimals],
            [...decimals, ...notDecimals],
          ],
        ]),
      ),
      clamp: [decimals, ranges],
      between: [decimals, ranges],
    })),
    ...(await holds("Predicate", EffectPredicate as unknown as Record<string, unknown>, {
      isTagged: [
        [
          ...values,
          { _tag: "A" },
          { _tag: "B", a: 1 },
          { _tag: 1 },
          Object.assign(() => 1, { _tag: "A" }),
          EffectOption.some(1),
          EffectResult.fail("A"),
        ],
        ["A", "Some", "Failure", 1, ""],
      ],
    })),
    ...(await holds("Number", EffectNumber as unknown as Record<string, unknown>, {
      clamp: [
        numbers,
        [
          { minimum: 0, maximum: 10 },
          { minimum: -0, maximum: 0 },
          { minimum: 10, maximum: 0 },
          { minimum: Number.NaN, maximum: 10 },
          { minimum: 0, maximum: Number.NaN },
          { minimum: Number.NEGATIVE_INFINITY, maximum: Number.POSITIVE_INFINITY },
        ],
      ],
    })),
  ];
  expect(wrong).toEqual([]);
});

/**
 * A matcher is held to effect by what a whole pipeline of it makes: each written once, over
 * the module it is given, and run on every input of a few kinds.
 */
const pipelines: ReadonlyArray<
  // The two modules are called the same way: a matcher is typed by what it is given.
  // oxlint-disable-next-line typescript/no-explicit-any
  readonly [string, (M: any) => (input: unknown) => unknown]
> = [
  [
    "value, tag, orElse",
    (M) => (input) =>
      M.value(input).pipe(
        M.tag("A", (a: any) => ["a", a.n]),
        M.tag("B", "C", () => "b or c"),
        M.orElse((other: unknown) => ["else", other]),
      ),
  ],
  [
    "value, when a pattern, exhaustive",
    (M) => (input) =>
      M.value(input).pipe(
        M.when({ _tag: "A", n: (n: unknown) => typeof n === "number" && n > 1 }, () => "big a"),
        M.when({ _tag: "A" }, () => "a"),
        M.when(M.any, () => "any"),
        M.exhaustive,
      ),
  ],
  [
    "value, not, option",
    (M) => (input) =>
      M.value(input).pipe(
        M.not({ _tag: "A" }, () => "not a"),
        M.option,
      ),
  ],
  [
    "value, whenOr and whenAnd, result",
    (M) => (input) =>
      M.value(input).pipe(
        M.whenOr({ _tag: "B" }, { _tag: "C" }, () => "b or c"),
        M.whenAnd({ _tag: "A" }, { n: 2 }, () => "a two"),
        M.result,
      ),
  ],
  [
    "type, tags exhaustive",
    (M) => (input) =>
      (M.type().pipe(M.tagsExhaustive({ A: () => "a", B: () => "b", C: () => "c" })) as any)(input),
  ],
  [
    "type, tags, orElse",
    (M) => (input) =>
      (
        M.type().pipe(
          M.tags({ A: (a: any) => a.n }),
          M.orElse(() => "none"),
        ) as any
      )(input),
  ],
  [
    "type, a literal, a tuple, exhaustive",
    (M) => (input) =>
      (
        M.type().pipe(
          M.when(1, () => "one"),
          M.when([1, 2], () => "pair"),
          M.when(M.string, () => "text"),
          M.orElse(() => "other"),
        ) as any
      )(input),
  ],
  [
    "valueTags, both ways",
    (M) => (input) => [
      (M.valueTags as any)(input, { A: () => "a", B: () => "b", C: () => "c" }),
      (M.valueTags as any)({ A: () => "a", B: () => "b", C: () => "c" })(input),
    ],
  ],
];
const matched = [
  { _tag: "A", n: 1 },
  { _tag: "A", n: 2 },
  { _tag: "A" },
  { _tag: "B" },
  { _tag: "C", n: 2 },
  { _tag: "D" },
  { n: 2 },
  1,
  "a",
  [1, 2],
  [1, 2, 3],
  null,
  undefined,
];

it("each matcher pipeline of the contract makes what effect's does", async () => {
  const ours = (await load("Match")) as unknown as typeof EffectMatch;
  const wrong: Array<string> = [];
  for (const [name, written] of pipelines) {
    for (const input of matched) {
      const a = ran(() => written(ours)(input));
      const b = ran(() => written(EffectMatch)(input));
      if (JSON.stringify(a) !== JSON.stringify(b))
        wrong.push(
          `${name} on ${JSON.stringify(input)}: ${JSON.stringify(a)}, effect ${JSON.stringify(b)}`,
        );
    }
  }
  expect(wrong).toEqual([]);
});

it("every contract is held to effect here", () => {
  // A contract no case above calls is not checked against effect: say so.
  const held = new Set([
    "Option",
    "Number",
    "Result",
    "DateTime",
    "BigDecimal",
    "Predicate",
    "Match",
  ]);
  const written = fs
    .readdirSync(contracts)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.slice(0, -3));
  expect(written.filter((module) => !held.has(module))).toEqual([]);
});
