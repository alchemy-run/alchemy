/**
 * Conformance of proofs: what a proof makes of code, held to what JavaScript makes of it.
 *
 * `cases.ts` holds the evaluator to JavaScript on values that are known. A proof runs the
 * same code on names for values, by other code (`crates/symbolic/src/prove.rs`), and these
 * cases hold that. Each is an expression over a state `s` the solver knows only by its
 * schema, and the states JavaScript is asked it of. See `crates/symbolic/AGENTS.md` for how
 * to write one.
 */
export interface ProofCase {
  /** The rows of the support table it runs through, as `kind:name`. */
  readonly rows: ReadonlyArray<string>;
  /** An expression over `s` that comes to a number, a text, a truth or nothing. */
  readonly js: string;
  /** The states it is asked of: a field left out is what `FIELDS` starts it at. */
  readonly given: ReadonlyArray<Record<string, unknown>>;
  /** The fields it reads, where it reads `s` whole. */
  readonly over?: ReadonlyArray<string>;
}

/** What a state can hold: the schema of each field, and what it is where a case says nothing. */
export const FIELDS: Record<string, { readonly schema: string; readonly from: unknown }> = {
  x: { schema: "Schema.Int", from: 0 },
  y: { schema: "Schema.Int", from: 0 },
  a: { schema: "Schema.Finite", from: 0 },
  b: { schema: "Schema.Finite", from: 0 },
  big: { schema: "Schema.BigInt", from: 0n },
  flag: { schema: "Schema.Boolean", from: false },
  name: { schema: "Schema.String", from: "" },
  other: { schema: "Schema.String", from: "" },
  // Not there at all, or a text.
  note: { schema: "Schema.optionalKey(Schema.String)", from: undefined },
  // Nothing, or a whole number.
  gone: { schema: "Schema.NullOr(Schema.Int)", from: null },
  items: { schema: "Schema.Array(Schema.Int)", from: [] },
  words: { schema: "Schema.Array(Schema.String)", from: [] },
  reals: { schema: "Schema.Array(Schema.Finite)", from: [] },
  shape: {
    schema:
      'Schema.Union([Schema.Struct({ _tag: Schema.Literal("Dot") }), Schema.Struct({ _tag: Schema.Literal("Box"), side: Schema.Int })])',
    from: { _tag: "Dot" },
  },
};

const MOST = Number.MAX_SAFE_INTEGER;

/** Values that have broken a proof, or could: every field is asked of each of its own. */
export const EDGES: Record<string, ReadonlyArray<unknown>> = {
  x: [0, 1, -1, 2, 7, -5, MOST, MOST - 1, -MOST, 94906267, 6004799503160661],
  y: [0, 1, -1, 3, 10, MOST, -MOST, 94906267],
  a: [0, 1, -1, 0.1, 0.5, 1.5, -2.5, 1e300, 5e-324, Number.MAX_VALUE, MOST],
  b: [0, 0.2, 0.7, 1, 3, -0.1, 1e308, 5e-324],
  big: [0n, 1n, -7n, 9007199254740993n],
  flag: [true, false],
  name: ["", "a", "ab", "b", '"', "\\", "\\u{61}", "\\u0061", "é", "😀", "\n", "-1", "1"],
  other: ["", "a", "b", "\\x61", "😀"],
  note: [undefined, "", "k"],
  gone: [null, 0, 4],
  items: [[], [1], [4], [9], [4, 9], [4, 4], [-1, 0, 1], [MOST, 1, 1]],
  reals: [[], [0.1], [0.5, 0.25], [0.2, 0.7]],
  words: [[], ["a"], ["a", "b"], ["a", "a"], ["paid", "open", "open"]],
  shape: [{ _tag: "Dot" }, { _tag: "Box", side: 0 }, { _tag: "Box", side: 3 }],
};

/** Functions the cases call, written once at the top of a model. */
export const helpers = `
const same = (a, b) => a === b || (a !== a && b !== b);
const inc = (a) => a + 1;
const above = (items, n) => items.filter((i) => i > n).length;
const anyAbove = (items, n) => items.some((i) => i > n);
const allAbove = (items, n) => items.every((i) => i > n);
const scaled = (items, k) => items.map((i) => i * k).reduce((sum, i) => sum + i, 0);
const tally = (words, word) => words.filter((one) => one === word).length;
const over = (n) => (i) => i > n;
const later = (n) => { let most = n; most = most + 1; return (i) => i > most; };
const branch = (a) => { if (a > 1) return "big"; else if (a === 1) return "one"; return "small"; };
const turn = (n) => { switch (n) { case 1: return "one"; case 2: case 3: return "few"; default: return "many"; } };
const falls = (n) => { let out = ""; switch (n) { case 1: out += "one"; case 2: out += "two"; break; default: out += "many"; } return out; };
const declared = (a) => { const b = a + 1, c = b + 1; let d; return d === undefined ? c : 0; };
const updated = (a) => { let b = a; b++; { let b = 5; b = b + 1; } b += 2; ; return b; };
const summed = (list) => { let sum = 0; for (const item of list) { if (item === 2) continue; sum += item; } return sum; };
const counted = (a) => { let sum = 0; for (let at = 0; at < 3; at++) sum += a; return sum; };
const whiling = (a) => { let turns = 0; while (turns < 3) { turns++; if (a === turns) break; } return turns; };
const doing = (a) => { let turns = a; let at = 0; do { turns++; at++; } while (at < 2); return turns; };
const defaulted = (a, b = 5) => a + b;
const resting = (first, ...rest) => rest.length;
const evens = function (n) { return n % 2 === 0; };
const Door = Schema.Union([
  Schema.Struct({ status: Schema.tag("Shut") }),
  Schema.Struct({
    status: Schema.tag("Ajar"),
    wide: Schema.Int.check(Schema.isGreaterThan(0)).pipe(Schema.withConstructorDefault(Effect.succeed(3))),
    by: Schema.String.check(Schema.isMinLength(1)),
  }),
]).pipe(Schema.toTaggedUnion("status"));
const Hall = Schema.Struct({ door: Door, more: Schema.Array(Door), last: Schema.NullOr(Door) });
const Timed = Schema.Struct({ at: Schema.Number.pipe(Schema.withConstructorDefault(Effect.sync(() => 1))) });
`;

const n = (x: number, y = 0) => ({ x, y });
const lists = [[], [1], [4], [9], [4, 9], [4, 4], [6, 7, 8]].map((items) => ({ items }));
const words = [[], ["open"], ["paid"], ["paid", "open", "open"]].map((held) => ({ words: held }));
const reals = [[], [0.1], [0.5, 0.25], [0.2, 0.7]].map((held) => ({ reals: held }));
const small = [n(0), n(1, 2), n(2, 1), n(3, 3), n(-4, 3), n(7, -2)];
const huge = [n(MOST), n(MOST, 1), n(MOST, MOST), n(-MOST, -2), n(94906267, 94906267)];
const fractions = [
  { a: 0.1, b: 0.2 },
  { a: 0.1, b: 0.7 },
  { a: 5e-324, b: 1 },
  { a: 1e308, b: 1e308 },
  { a: 1.5, b: -0.5 },
];
const texts = EDGES.name!.map((name) => ({ name, other: "a" }));

const one = (rows: string, js: string, given: ProofCase["given"], over?: ReadonlyArray<string>) =>
  ({ rows: rows.split(/ (?=\w+:)/), js, given, ...(over ? { over } : {}) }) satisfies ProofCase;

export const proofCases: ReadonlyArray<ProofCase> = [
  // Whole numbers: small ones, and ones a sum of which JavaScript rounds.
  ...["+", "-", "*"].flatMap((operator) => [
    one(`binary:${operator} syntax:BinaryExpression`, `s.x ${operator} s.y`, [...small, ...huge]),
    one(`binary:${operator}`, `s.x ${operator} 2 > s.x ${operator} 1`, [...small, ...huge]),
    one(`binary:${operator}`, `(s.x ${operator} s.y) - s.y === s.x`, [...small, ...huge]),
    one(`binary:${operator}`, `s.a ${operator} s.b`, fractions),
    one(`binary:${operator}`, `(s.a ${operator} s.b) - s.b === s.a`, fractions),
  ]),
  one("binary:*", "(s.x * 3) % 3", [...small, ...huge]),
  one("binary:*", "s.a * 3 - s.a * 2 === s.a", fractions),
  one("binary:*", "s.a > 0 && s.a * 0.5 > 0", fractions),
  one("binary:+", "s.a + 1 > s.a", fractions),
  one("binary:/", "s.x / 2", [...small, ...huge]),
  one("binary:/", "s.x / s.y", [...small, n(1, 0)]),
  one("binary:%", "s.x % 3", [...small, ...huge]),
  one("binary:%", "s.x % s.y", [...small, n(1, 0)]),
  one("binary:%", "s.a % 1", fractions),
  ...["===", "!==", "<", "<=", ">", ">="].flatMap((operator) => [
    one(`binary:${operator}`, `s.x ${operator} s.y`, [...small, ...huge]),
    one(`binary:${operator}`, `s.a ${operator} s.b`, fractions),
    one(`binary:${operator}`, `s.name ${operator} s.other`, texts),
  ]),
  one("binary:===", "s.gone === 0", [{ gone: null }, { gone: 0 }, { gone: 4 }]),
  one("binary:===", "s.items === s.items", lists),
  one("binary:=== literal:boolean", "s.flag === true", [{ flag: true }, { flag: false }]),
  one("binary:== null", "s.gone == null", [{ gone: null }, { gone: 0 }]),
  one("binary:!= null", "s.note != null", [{}, { note: "" }]),
  one("unary:-", "-s.x", [...small, ...huge]),
  one("unary:-", "-s.a", fractions),
  one("unary:+", "+s.x", small),
  one("unary:!", "!s.x", small),
  one("unary:!", "!s.name", texts),
  one("unary:typeof", "typeof s.gone", [{ gone: null }, { gone: 0 }]),
  one("unary:typeof", "typeof s.x + typeof s.name + typeof s.flag", [{}]),
  one("unary:void", "void s.x", small),
  one("literal:bigint", "s.big + 1n > s.big", [{ big: 9007199254740993n }, { big: -7n }]),
  one("literal:bigint", "s.big / 2n === -3n", [{ big: -7n }, { big: 7n }]),
  one("literal:bigint", "s.big % 2n === -1n", [{ big: -7n }, { big: 7n }]),
  one("literal:regex", "/a/.test(s.name)", texts),
  // Nothing, and what is not there.
  one("logical:?? literal:null", "s.gone ?? 9", [{ gone: null }, { gone: 0 }, { gone: 4 }]),
  one("logical:?? literal:undefined", '(s.note ?? "none") === "none"', [{}, { note: "" }]),
  one("logical:||", "s.x || s.y", small),
  one("logical:||", 's.name || "none"', texts),
  one("logical:&&", "s.x && s.y", small),
  one("logical:&& syntax:LogicalExpression", "s.flag && s.x > 1", [
    { flag: true, x: 2 },
    { flag: true, x: 0 },
    { flag: false, x: 2 },
  ]),
  one("syntax:ChainExpression", "s.note?.startsWith('k')", [{}, { note: "k" }, { note: "" }]),
  one(
    "syntax:ObjectExpression syntax:SpreadElement",
    '({ note: "was", ...s }).note',
    [{}, { note: "k" }],
    ["note"],
  ),
  one(
    "syntax:ObjectExpression",
    '"note" + ({ ...s, note: undefined }).note',
    [{}, { note: "k" }],
    ["note"],
  ),
  one("library:Object.keys", "Object.keys(s).length", [{}, { note: "k" }], ["note", "x"]),
  one(
    "library:Object.keys method:includes",
    'Object.keys(s).includes("note")',
    [{}, { note: "k" }],
    ["note", "x"],
  ),
  one("library:Object.values", "Object.values(s).length", [{}, { note: "k" }], ["note", "x"]),
  one("library:Object.entries", "Object.entries(s).length", [{}, { note: "k" }], ["note", "x"]),
  // Text, with what a solver could read as something else.
  one("literal:string", 's.name === "\\\\u{61}"', texts),
  one("literal:string", 's.name === "\\\\"', texts),
  one("literal:string", "s.name === '\"'", texts),
  one("literal:string", 's.name === "😀"', texts),
  one("binary:+", "s.name + s.other", texts),
  one("binary:+", '(s.name + "-1") === "a-1"', texts),
  one("syntax:TemplateLiteral", "`${s.name}|${s.other}`", texts),
  one("syntax:TemplateLiteral", "`${s.x}`", [n(0), n(-4), n(12), n(MOST)]),
  one("syntax:TemplateLiteral", "`${s.x * s.y}`", [n(3, 3), n(1e12, 1e12)]),
  one("syntax:TemplateLiteral", "`${s.x + s.y}` === `${s.x + s.y + 1}`", [n(MOST, 1)]),
  one("syntax:TemplateLiteral", "`${s.a}`", fractions),
  one("syntax:TemplateLiteral", "`${s.flag}|${s.note}`", [{ flag: true }, { note: "k" }]),
  ...["startsWith", "endsWith", "includes"].flatMap((method) => [
    one(
      `method:${method === "includes" ? "text.includes" : method}`,
      `s.name.${method}("a")`,
      texts,
    ),
    one(
      `method:${method === "includes" ? "text.includes" : method}`,
      `s.name.${method}("\\\\u0061")`,
      texts,
    ),
    one(
      `method:${method === "includes" ? "text.includes" : method}`,
      `s.name.${method}(s.other)`,
      texts,
    ),
  ]),
  one("method:length", "s.name.length", texts),
  ...[
    ["trim", "trim()"],
    ["toLowerCase", "toLowerCase()"],
    ["toUpperCase", "toUpperCase()"],
    ["split", 'split("b").length'],
    ["text.slice", "slice(1)"],
    ["substring", "substring(0, 1)"],
    ["lastIndexOf", 'lastIndexOf("a")'],
    ["charAt", "charAt(0)"],
    ["charCodeAt", "charCodeAt(0)"],
    ["codePointAt", "codePointAt(0)"],
    ["padStart", 'padStart(3, "a")'],
    ["padEnd", 'padEnd(3, "a")'],
    ["repeat", "repeat(2)"],
    ["replace", 'replace("a", "b")'],
    ["replaceAll", 'replaceAll("a", "b")'],
    ["text.concat", 'concat("b")'],
    ["indexOf", 'indexOf("a")'],
  ].map(([row, call]) => one(`method:${row}`, `s.name.${call}`, texts)),
  // A list written out of what is not known: what is called on it is given each item, its
  // place and the list.
  ...[
    ["every", "every((v, i) => i === undefined)"],
    ["some", "some((v, i) => i === 1)"],
    ["filter", "filter((v, i) => i === 0).length"],
    ["filter", "filter((v) => v > 1).length"],
    ["map", "map((v, i) => v + i)[1]"],
    ["map", "map((v, i, all) => all.length)[0]"],
    ["map", "map((...all) => all.length)[0]"],
    ["flatMap", "flatMap((v, i) => (i === 0 ? [v, v] : [])).length"],
    ["reduce", "reduce((sum, v, i) => sum + (i === undefined ? 0 : 1), 0)"],
    ["reduce", "reduce((sum, v) => sum + v, 0)"],
    ["reduce", "reduce((sum, v) => sum + v)"],
    ["reduce", "reduce((most, v) => (v > most ? v : most), 0)"],
    ["includes", "includes(2)"],
    ["concat", "concat([s.x]).length"],
    ["concat", "concat(s.x).length"],
    ["find", "find((v) => v > 1)"],
    ["findIndex", "findIndex((v, i) => i === 1)"],
    ["findLast", "findLast((v) => v > 1)"],
    ["findLastIndex", "findLastIndex((v) => v > 1)"],
    ["at", "at(-1)"],
    ["indexOf", "indexOf(2)"],
    ["slice", "slice(1).length"],
    ["join", 'join("-")'],
    ["length", "length"],
  ].map(([row, call]) => one(`method:${row} syntax:ArrayExpression`, `[s.x, s.y].${call}`, small)),
  one("syntax:MemberExpression", "[s.x, s.y][1]", small),
  one("syntax:MemberExpression", "[s.x, s.y][2]", small),
  // A list a state holds, of which nothing is known: what is said of it by one function is
  // not what is said of it by another, nor by the same one holding something else.
  one("method:filter", "above(s.items, 3) === above(s.items, 5)", lists),
  one("method:filter", "above(s.items, 3) >= above(s.items, 5)", lists),
  one("method:filter", 'tally(s.words, "paid") === tally(s.words, "open")', words),
  one("method:filter", "s.items.filter(over(1)).length === s.items.filter(over(5)).length", lists),
  one(
    "method:filter",
    "s.items.filter(later(1)).length === s.items.filter(later(5)).length",
    lists,
  ),
  one("method:filter", "s.items.filter((i) => i > 3).length <= s.items.length", lists),
  one("method:filter", "s.items.filter((v, i) => i === 0).length", lists),
  one("method:some", "anyAbove(s.items, 3) === anyAbove(s.items, 8)", lists),
  one("method:some", "s.items.some((v, i) => i === undefined)", lists),
  one("method:every", "allAbove(s.items, 3) === allAbove(s.items, 8)", lists),
  one("method:every", "s.items.every((v, i) => i === 0)", lists),
  one("method:every", "s.items.every((...all) => all.length === 1)", lists),
  one("method:every", "s.items.every((v, i = 5) => i === 5)", lists),
  one("method:map", "scaled(s.items, 1) === scaled(s.items, 2)", lists),
  one("method:map", "s.items.map((v, i) => i).reduce((sum, i) => sum + i, 0)", lists),
  one("method:flatMap", "s.items.flatMap((i) => [i, i]).length === s.items.length", lists),
  one("method:reduce", "s.items.reduce((sum, i) => sum + i, 0)", [
    ...lists,
    { items: [MOST, 1, 1] },
  ]),
  one(
    "method:reduce",
    "s.items.reduce((sum, i) => sum + i, 0) === s.items.reduce((sum, i) => i + sum, 1)",
    lists,
  ),
  // Which fraction is added first makes a difference, and which whole number does not.
  ...["items", "reals"].flatMap((name) => {
    const given = name === "items" ? [...lists, { items: [-40, 24] }] : reals;
    const total = "reduce((sum, i) => sum + i, 0)";
    return [
      one("method:reduce", `[...s.${name}, 3].${total} === [3, ...s.${name}].${total}`, given),
      one("method:reduce", `s.${name}.${total} + 3 === [3, ...s.${name}].${total}`, given),
      one("method:reduce", `[0.1, ...s.${name}].${total} === [...s.${name}, 0.1].${total}`, given),
      one("method:reduce", `s.${name}.${total} === s.${name}.${total}`, given),
      one("method:reduce", `s.${name}.map((i) => i * 0.1).${total}`, given),
      one("method:reduce", `s.${name}.${total} * 3 - s.${name}.${total}`, given),
      one("method:flatMap", `s.${name}.flatMap((i) => [i, 0.1]).${total}`, given),
    ];
  }),
  one("method:reduce", "s.items.reduce((sum, i) => sum + i, 0) * 9007199254740991", lists),
  one("method:length", "s.items.length", lists),
  one("method:concat", "s.items.concat([1]).length > s.items.length", lists),
  one("syntax:SpreadElement", "[...s.items, 1].length === s.items.length + 1", lists),
  one("syntax:SpreadElement", "[...s.items, 1][0]", lists),
  one("method:includes", "s.items.includes(4)", lists),
  one("method:find", "s.items.find((i) => i > 3)", lists),
  // Forms of code.
  one("syntax:ConditionalExpression", "s.x > 1 ? s.y : -s.y", small),
  one("syntax:ConditionalExpression", 's.flag ? "a" : s.name', [{ flag: true }, { name: "b" }]),
  one("syntax:ArrowFunctionExpression syntax:CallExpression syntax:Identifier", "inc(s.x)", [
    ...small,
    ...huge,
  ]),
  one("syntax:FunctionExpression", "evens(s.x)", small),
  one("syntax:UnaryExpression syntax:ParenthesizedExpression literal:number", "-(s.x + 1)", small),
  one("syntax:Literal", "s.x === 1", small),
  one("syntax:IfStatement syntax:BlockStatement syntax:ReturnStatement", "branch(s.x)", small),
  one("syntax:SwitchStatement", "turn(s.x)", small),
  one("syntax:SwitchStatement syntax:BreakStatement", "falls(s.x)", small),
  one("syntax:VariableDeclaration", "declared(s.x)", small),
  one(
    "syntax:UpdateExpression syntax:AssignmentExpression syntax:ExpressionStatement syntax:EmptyStatement",
    "updated(s.x)",
    small,
  ),
  one("syntax:ForOfStatement syntax:ContinueStatement", "summed([s.x, 2, s.y])", small),
  one("syntax:ForOfStatement", "summed(s.items)", lists),
  one("syntax:ForStatement", "counted(s.x)", [...small, ...huge]),
  one("syntax:WhileStatement", "whiling(s.x)", small),
  one("syntax:DoWhileStatement", "doing(s.x)", small),
  one("syntax:AssignmentPattern", "defaulted(s.x) + defaulted(s.x, s.y)", small),
  one(
    "syntax:AssignmentPattern syntax:ObjectPattern",
    '(({ note = "none" }) => note)(s)',
    [{}, { note: "k" }],
    ["note"],
  ),
  one("syntax:RestElement", "resting(s.x, s.y, s.x)", small),
  one("syntax:ArrayPattern", "(([p, q]) => p - q)([s.x, s.y])", small),
  one(
    "syntax:TSAsExpression syntax:TSNonNullExpression syntax:TSSatisfiesExpression syntax:TSTypeAssertion",
    "((s.x as number)! satisfies number) + (<number>s.y)",
    small,
  ),
  one(
    "syntax:MemberExpression",
    's.shape._tag === "Box" ? s.shape.side : -1',
    EDGES.shape!.map((shape) => ({ shape })),
  ),
  one("syntax:NewExpression", "new Bare({ v: s.x }).v", small),
  // The library a proof reads by itself, and not by its contract.
  ...["max", "min"].map((member) =>
    one(`library:Math.${member}`, `Math.${member}(s.x, s.y)`, [...small, ...huge]),
  ),
  one("library:Math.max", "Math.max(s.a, s.b)", fractions),
  one("library:Math.max", "Math.max(s.x, s.y, 3)", small),
  one("library:Math.abs", "Math.abs(s.x)", [...small, ...huge]),
  ...["floor", "ceil", "round", "trunc"].map((member) =>
    one(`library:Math.${member}`, `Math.${member}(s.a)`, [...fractions, { a: -2.5 }, { a: 2.5 }]),
  ),
  one("library:Math.floor", "Math.floor(s.x / 2)", [...small, ...huge]),
  // What a schema's own make gives a field that is left out, and what asks which case a value is.
  one("library:Schema.*", 'Door.cases.Ajar.make({ by: "x" }).wide + s.x', small),
  one("library:Schema.*", 'Door.cases.Ajar.make({ by: "x", wide: s.x }).wide', [n(1), n(2), n(7)]),
  one("library:Schema.*", 'Door.cases.Ajar.make({ by: "x", wide: s.x }).status', [n(1), n(7)]),
  one(
    "library:Schema.*",
    'Hall.make({ door: { status: "Ajar", by: "x" }, more: [], last: null }).door.wide === s.x',
    [n(3), n(0)],
  ),
  one("library:Schema.*", 'Door.guards.Ajar({ status: "Ajar", wide: s.x, by: "x" })', small),
  one(
    "library:Schema.*",
    'Door.guards.Ajar({ status: "Ajar", wide: 1, by: s.name })',
    ["", "a"].map((name) => ({ name })),
  ),
  one("library:Schema.*", 'Door.isAnyOf(["Shut"])({ status: s.name })', [
    { name: "Shut" },
    { name: "Ajar" },
    { name: "" },
  ]),
  one(
    "library:Schema.*",
    'Door.match({ status: "Ajar", wide: s.x, by: "x" }, { Shut: () => 0, Ajar: (door) => door.wide })',
    small,
  ),
  one("library:Schema.*", "Timed.make({}).at + s.x", small),
];

/** Rows a case over a state cannot say, and where a proof of each is held to JavaScript. */
export const elsewhere: Record<string, string> = {
  "syntax:YieldExpression":
    "a policy, a saga or an effectful rule: `NativeProofs.test.ts` and the fixture models",
};
