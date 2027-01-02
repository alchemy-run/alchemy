/**
 * A case for each row of the engine's support table (`symbolic --support`).
 *
 * Each is an expression that is true when JavaScript runs it, over the state `s` the
 * generated model holds and the helpers below. The test writes it into a model twice, as a
 * rule and as its opposite, and holds the engine to JavaScript on both: the rule stands, and
 * its opposite is broken. A case of a row the engine refuses is one it has to say it did
 * not run.
 */
export interface Case {
  /** The rows it runs through, as `kind:name`. */
  readonly rows: ReadonlyArray<string>;
  /** True in JavaScript. */
  readonly js: string;
  /** The engine refuses it: neither the rule nor its opposite is looked at. */
  readonly refused?: true;
}

/** What the state of the generated model holds once it is lit. */
export const state = `{
  zero: 0,
  one: 1,
  two: 2,
  half: 0.5,
  less: -1,
  text: "abc",
  empty: "",
  list: [3, 1, 2],
  none: [],
  words: ["b", "a"],
  nothing: null,
  pair: { b: 1, a: 2 },
  flag: true,
}`;

/** Functions the cases call: each is written once, at the top of the generated model. */
export const helpers = `
const ONE = 1;
const noFunction = undefined;
const inc = (a) => a + 1;
const same = (a, b) => (a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b);
const tag = (strings) => strings[0];
const ident = <T,>(a: T): T => a;
const self = { v: 1, get() { return this.v; } };
class Plain {}
const blocky = (a) => { const b = a; { const b = 5; inc(b); } return b; };
const firstBig = (list) => { for (const item of list) { if (item > 2) return item; } return 0; };
const stopAt = (list) => { for (const item of list) { if (item < 3) break; return 9; } return 7; };
const emptyStatement = (a) => { ; return a; };
const expressionStatement = (a) => { a + 1; return a; };
const branch = (a) => { if (a > 1) return "big"; else if (a === 1) return "one"; return "small"; };
const turn = (n) => { switch (n) { case 1: return "one"; case 2: case 3: return "few"; default: return "many"; } };
const declared = (a) => { const b = a + 1, c = b + 1; let d; return d === undefined ? c : 0; };
const assigned = (a) => { let b = a; b = b + 1; return b; };
const updated = (a) => { let b = a; b++; return b; };
const skipping = (list) => { const kept = []; for (const item of list) { if (item === 1) continue; return item; } return kept.length; };
const counting = (n) => { for (let at = 0; at < n; at = at + 1) { return at; } return n; };
const keysOf = (o) => { for (const key in o) { return key; } return ""; };
const whiling = (n) => { while (n > 0) { return n; } return 0; };
const doing = (n) => { do { return n; } while (n > 0); };
const labelled = (list) => { outer: for (const item of list) { break outer; } return 1; };
const throwing = (a) => { try { throw 1; } catch { return a; } };
const innerFunction = (a) => { function f(b) { return b + 1; } return f(a); };
const innerClass = (a) => { class Inner {} return Inner ? a : 0; };
const debugged = (a) => { debugger; return a; };
const defaulted = (a, b = a + 1, ...rest) => a + b + rest.length;
const varred = (a) => { var b = a; return b; };
const getter = { get v() { return 1; } };
const band = (n) => { let out = ""; switch (n) { case 1: out = out + "one"; case 2: out += "two"; break; default: out += "many"; case 3: out += "three"; } return out; };
const summed = (list) => { let sum = 0; for (const item of list) { if (item > 2) continue; sum += item; } return sum; };
const counted = (most) => { let count = 0; for (let at = 0; at < most; at++) count += at; return count; };
const stepped = () => { let seen = ""; for (let at = 10; at > 0; at -= 4) { if (at === 6) continue; seen += at; } return seen; };
const forever = () => { let turns = 0; for (;;) { turns++; if (turns > 3) break; } return turns; };
const halved = (from) => { let left = from; let steps = 0; while (left > 1) { left = left / 2; steps++; } return steps; };
const once = (n) => { let turns = 0; do { turns++; } while (turns < n); return turns; };
const nested = () => { let found = 0; for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) { if (b > a) break; found++; } } return found; };
const branched = (a) => { let out = "none"; if (a > 1) { out = "big"; } else if (a === 1) { let inner = "one"; out = inner; } return out; };
const defaulting = (a) => { let b = a; b ??= 5; let c = 0; c ||= 7; let d = 1; d &&= 9; let e = 10; e -= 1; e *= 2; e /= 3; e %= 4; return b + "," + c + "," + d + "," + e; };
const shadowed = (a) => { let b = a; { let b = 5; b = b + 1; } return b; };
const early = (list) => { let seen = 0; for (const item of list) { seen++; if (item === 1) return seen; } return -1; };
const inExpression = (a) => { let b = a; const c = (b = b + 1); return b + c; };
const postfix = (a) => { let b = a; const c = b++; return b + c; };
const sharedWithInner = (a) => { let b = a; const read = () => b; b = b + 1; return read(); };
const givenByInner = (a) => { let b = a; const bump = () => { b = b + 1; }; bump(); return b; };
const fieldGiven = (a) => { const o = { v: a }; o.v = 2; return o.v; };
const placeGiven = (a) => { const l = [a]; l[0] = 2; return l[0]; };
let outer = 1;
const outerGiven = () => { outer = 2; return outer; };
const spreading = (a, b, c) => a + b * 10 + (c ?? 0) * 100;
class Bare extends Schema.Class<Bare>("Bare")({ a: Schema.Number }) {}
class Chip extends Schema.TaggedClass<Chip>()("Chip", { worth: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)), color: Schema.String }) {}
const at = Optic.id();
const worth = at.key("chip").compose(Schema.toIso(Chip)).key("worth");
const big = at.key("list").forEach((n) => n.check(Schema.isGreaterThan(1)));
const firstOf = Optic.makeOptional(
  (list) => (list.length > 0 ? Result.succeed(list[0]) : Result.fail(new SchemaIssue.MissingKey(undefined))),
  (item, list) => (list.length > 0 ? Result.succeed([item, ...list.slice(1)]) : Result.fail(new SchemaIssue.MissingKey(undefined))),
);
const even = Optic.makePrism((n) => (n % 2 === 0 ? Result.succeed(n) : Result.fail(new SchemaIssue.MissingKey(undefined))), (n) => n);
const boxed = Optic.makeIso((box) => box.v, (v) => ({ v }));
const head = Optic.makeLens((list) => list[0] ?? 0, (item, list) => (list.length > 0 ? [item, ...list.slice(1)] : list));
const rec = (o) => Object.entries(o).reduce((out, [key, held], at) => out + (at > 0 ? "," : "") + key + ":" + held, "");
const Shape = Schema.TaggedUnion({ Dot: {}, Box: { side: Schema.Int.check(Schema.isGreaterThan(0)) } });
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
const Named = Schema.TaggedUnion({ Tag: { name: Schema.String.check(Schema.isMinLength(2)) } });
const Pin = Schema.TaggedStruct("Pin", { at: Schema.Number, note: Schema.optional(Schema.String) });
`;

export const cases: ReadonlyArray<Case> = [
  // What a list and a text are asked.
  {
    rows: ["method:findIndex"],
    js: "s.list.findIndex((item) => item < 3) === 1 && s.list.findIndex((item, at) => item > 9 || at > 9) === -1",
  },
  {
    rows: ["method:findLast"],
    js: "s.list.findLast((item) => item < 3) === 2 && s.list.findLast((item) => item > 9) === undefined",
  },
  {
    rows: ["method:findLastIndex"],
    js: "s.list.findLastIndex((item) => item < 3) === 2 && s.none.findLastIndex(() => true) === -1",
  },
  {
    rows: ["method:at"],
    js: "s.list.at(0) === 3 && s.list.at(-1) === 2 && s.list.at(9) === undefined && s.text.at(-1) === 'c' && s.text.at(5) === undefined",
  },
  {
    rows: ["method:indexOf"],
    js: "s.list.indexOf(1) === 1 && s.list.indexOf(9) === -1 && s.text.indexOf('c') === 2 && s.text.indexOf('z') === -1 && s.text.indexOf('a', 1) === -1",
  },
  {
    rows: ["method:join"],
    js: "s.list.join('-') === '3-1-2' && s.list.join() === '3,1,2' && [1, null, undefined, 'a'].join('') === '1a' && s.none.join('-') === ''",
  },
  {
    rows: ["method:split"],
    js: "s.text.split('b').length === 2 && s.text.split('')[2] === 'c' && s.text.split('z')[0] === 'abc' && 'a,b,c'.split(',', 2).length === 2 && s.empty.split('').length === 0 && s.empty.split(',').length === 1 && s.text.split()[0] === 'abc'",
  },
  {
    rows: ["method:text.slice"],
    js: "s.text.slice(1) === 'bc' && s.text.slice(-2, -1) === 'b' && s.text.slice(2, 1) === '' && s.text.slice() === 'abc'",
  },
  {
    rows: ["method:substring"],
    js: "s.text.substring(1) === 'bc' && s.text.substring(2, 0) === 'ab' && s.text.substring(-1, 1) === 'a'",
  },
  {
    rows: ["method:lastIndexOf"],
    js: "'abcabc'.lastIndexOf('b') === 4 && 'abcabc'.lastIndexOf('b', 3) === 1 && s.text.lastIndexOf('z') === -1",
  },
  {
    rows: ["method:charAt"],
    js: "s.text.charAt(1) === 'b' && s.text.charAt(9) === '' && s.text.charAt() === 'a'",
  },
  {
    rows: ["method:charCodeAt"],
    js: "s.text.charCodeAt(0) === 97 && s.text.charCodeAt(9) !== s.text.charCodeAt(9)",
  },
  {
    rows: ["method:codePointAt"],
    js: "s.text.codePointAt(1) === 98 && s.text.codePointAt(9) === undefined",
  },
  {
    rows: ["method:padStart"],
    js: "s.text.padStart(5) === '  abc' && s.text.padStart(6, 'xy') === 'xyxabc' && s.text.padStart(2) === 'abc'",
  },
  {
    rows: ["method:padEnd"],
    js: "s.text.padEnd(5, '-') === 'abc--' && s.text.padEnd(1) === 'abc'",
  },
  { rows: ["method:repeat"], js: "s.text.repeat(2) === 'abcabc' && s.text.repeat(0) === ''" },
  {
    rows: ["method:replace"],
    js: "'aXbXc'.replace('X', '-') === 'a-bXc' && s.text.replace('z', '-') === 'abc'",
  },
  {
    rows: ["method:replaceAll"],
    js: "'aXbXc'.replaceAll('X', '-') === 'a-b-c' && s.text.replaceAll('', '-') === '-a-b-c-'",
  },
  { rows: ["method:text.concat"], js: "s.text.concat('d', 1) === 'abcd1'" },
  // Expressions.
  {
    rows: ["syntax:ArrayExpression", "syntax:SpreadElement"],
    js: "[s.one, ...s.list, ...s.none].length === 4",
  },
  { rows: ["syntax:ArrayExpression"], js: "[s.one, s.two][1] === 2 && [].length === 0" },
  {
    rows: ["syntax:ArrowFunctionExpression"],
    js: "((a) => a + 1)(s.one) === 2 && ((a) => { return a; })(s.two) === 2",
  },
  { rows: ["syntax:FunctionExpression"], js: "(function (a) { return a + 1; })(s.one) === 2" },
  {
    rows: ["syntax:CallExpression", "syntax:Identifier"],
    js: "inc(s.one) === 2 && inc(inc(ONE)) === 3",
  },
  {
    rows: ["syntax:CallExpression"],
    js: "inc() !== inc() && defaulted(1) === 3 && defaulted(1, 2, 3, 4) === 5",
  },
  {
    rows: ["syntax:CallExpression", "syntax:SpreadElement"],
    js: "spreading(...s.list) === 213 && spreading(s.one, ...s.none, ...[2]) === 21 && Math.max(...s.list) === 3",
  },
  {
    rows: ["syntax:ChainExpression"],
    js: "s.nothing?.x === undefined && s.pair?.a === 2 && s.words[9]?.length === undefined && s.nothing?.[0] === undefined",
  },
  {
    rows: ["syntax:ChainExpression"],
    js: "noFunction?.(1) === undefined && s.nothing?.x.y.z === undefined && s.nothing?.f() === undefined",
  },
  {
    rows: ["syntax:ConditionalExpression"],
    js: "(s.one > s.zero ? 'a' : 'b') === 'a' && (s.zero ? 1 : s.one ? 2 : 3) === 2",
  },
  {
    rows: ["syntax:MemberExpression"],
    js: "s.pair.a === 2 && s.pair['a'] === 2 && s.list[0] === 3 && s.list[s.one] === 1",
  },
  {
    rows: ["syntax:MemberExpression"],
    js: "s.pair.missing === undefined && s.text.missing === undefined && s.one.missing === undefined",
  },
  { rows: ["syntax:NewExpression"], js: "new Lit({})._tag === 'Lit'" },
  {
    rows: ["syntax:ObjectExpression", "syntax:SpreadElement"],
    js: "({ a: s.one, ['b' + s.one]: 2, ...s.pair }).b1 === 2 && ({ a: 9, ...s.pair }).a === 2 && ({ ...s.pair, a: 9 }).a === 9",
  },
  {
    rows: ["syntax:ObjectExpression"],
    js: "({ one: s.one, 2: 'two', 'three four': 3 })['three four'] === 3 && ({ 2: 'two' })[2] === 'two'",
  },
  { rows: ["syntax:ObjectExpression"], js: "({ f(a) { return a + 1; } }).f(s.one) === 2" },
  {
    rows: ["syntax:ParenthesizedExpression"],
    js: "(s.one) === 1 && ((s.one + s.two) * s.two) === 6",
  },
  {
    rows: ["syntax:TemplateLiteral"],
    js: "`${s.one}-${s.text}` === '1-abc' && `plain` === 'plain' && `${s.list}` === '3,1,2' && `${s.flag}${s.nothing}${s.list[9]}` === 'truenullundefined'",
  },
  { rows: ["syntax:TSAsExpression"], js: "(s.one as number) === 1" },
  { rows: ["syntax:TSSatisfiesExpression"], js: "(s.one satisfies number) === 1" },
  { rows: ["syntax:TSNonNullExpression"], js: "s.one! === 1" },
  { rows: ["syntax:TSTypeAssertion"], js: "(<number>s.one) === 1" },
  {
    rows: ["syntax:AssignmentExpression"],
    js: "assigned(s.one) === 2 && branched(2) + branched(s.one) + branched(s.zero) === 'bigonenone'",
  },
  {
    rows: ["syntax:AssignmentExpression"],
    js: "defaulting(s.nothing) === '5,7,9,2' && shadowed(s.one) === 1",
  },
  {
    rows: ["syntax:AssignmentExpression", "syntax:SwitchStatement"],
    js: "band(s.one) + '|' + band(2) + '|' + band(3) + '|' + band(7) === 'onetwo|two|three|manythree'",
  },
  { rows: ["syntax:UpdateExpression"], js: "updated(s.one) === 2" },
  // Another value given where the order it is given in is not followed.
  { rows: ["syntax:AssignmentExpression"], js: "inExpression(s.one) === 4", refused: true },
  { rows: ["syntax:UpdateExpression"], js: "postfix(s.one) === 3", refused: true },
  { rows: ["syntax:AssignmentExpression"], js: "sharedWithInner(s.one) === 2", refused: true },
  { rows: ["syntax:AssignmentExpression"], js: "givenByInner(s.one) === 2", refused: true },
  { rows: ["syntax:AssignmentExpression"], js: "fieldGiven(s.one) === 2", refused: true },
  { rows: ["syntax:AssignmentExpression"], js: "placeGiven(s.one) === 2", refused: true },
  { rows: ["syntax:AssignmentExpression"], js: "outerGiven() === 2", refused: true },
  { rows: ["syntax:AwaitExpression"], js: "(async () => await 1)() !== undefined", refused: true },
  { rows: ["syntax:SequenceExpression"], js: "(s.zero, s.one) === 1", refused: true },
  { rows: ["syntax:TaggedTemplateExpression"], js: "tag`a` === 'a'", refused: true },
  { rows: ["syntax:ThisExpression"], js: "self.get() === 1", refused: true },
  {
    rows: ["syntax:ClassExpression", "syntax:Super"],
    js: "new (class extends Plain { constructor() { super(); } })() !== undefined",
    refused: true,
  },
  { rows: ["syntax:ImportExpression"], js: "import('effect/Schema') !== undefined", refused: true },
  { rows: ["syntax:MetaProperty"], js: "import.meta !== undefined", refused: true },
  { rows: ["syntax:TSInstantiationExpression"], js: "(ident<number>)(s.one) === 1", refused: true },

  // Statements.
  { rows: ["syntax:BlockStatement"], js: "blocky(s.one) === 1" },
  {
    rows: ["syntax:ForOfStatement", "syntax:ReturnStatement"],
    js: "firstBig(s.list) === 3 && firstBig(s.none) === 0",
  },
  {
    rows: ["syntax:BreakStatement", "syntax:ForOfStatement"],
    js: "stopAt(s.list) === 9 && stopAt([1, 5]) === 7",
  },
  { rows: ["syntax:EmptyStatement"], js: "emptyStatement(s.one) === 1" },
  { rows: ["syntax:ExpressionStatement"], js: "expressionStatement(s.one) === 1" },
  {
    rows: ["syntax:IfStatement", "syntax:ReturnStatement"],
    js: "branch(2) + branch(s.one) + branch(s.zero) === 'bigonesmall'",
  },
  {
    rows: ["syntax:SwitchStatement"],
    js: "turn(s.one) + turn(2) + turn(3) + turn(9) === 'onefewfewmany'",
  },
  { rows: ["syntax:VariableDeclaration"], js: "declared(s.one) === 3" },
  { rows: ["syntax:VariableDeclaration"], js: "varred(s.one) === 1", refused: true },
  {
    rows: ["syntax:ContinueStatement", "syntax:ForOfStatement"],
    js: "skipping([1, 3]) === 3 && summed([1, 5, 2, 9]) === 3",
  },
  {
    rows: ["syntax:ForStatement"],
    js: "counting(s.two) === 0 && counted(4) === 6 && counted(s.zero) === 0 && forever() === 4",
  },
  {
    rows: ["syntax:ForStatement", "syntax:ContinueStatement"],
    js: "stepped() === '102' && nested() === 6",
  },
  {
    rows: ["syntax:ForOfStatement", "syntax:ReturnStatement"],
    js: "early(s.list) === 2 && early(s.none) === -1",
  },
  { rows: ["syntax:ForInStatement"], js: "keysOf(s.pair) === 'b'", refused: true },
  {
    rows: ["syntax:WhileStatement"],
    js: "whiling(s.two) === 2 && halved(8) === 3 && halved(s.one) === 0",
  },
  {
    rows: ["syntax:DoWhileStatement"],
    js: "doing(s.two) === 2 && once(s.zero) === 1 && once(3) === 3",
  },
  { rows: ["syntax:LabeledStatement"], js: "labelled(s.list) === 1", refused: true },
  {
    rows: ["syntax:ThrowStatement", "syntax:TryStatement"],
    js: "throwing(s.one) === 1",
    refused: true,
  },
  { rows: ["syntax:FunctionDeclaration"], js: "innerFunction(s.one) === 2", refused: true },
  { rows: ["syntax:ClassDeclaration"], js: "innerClass(s.one) === 1", refused: true },
  { rows: ["syntax:DebuggerStatement"], js: "debugged(s.one) === 1", refused: true },
  { rows: ["syntax:ObjectExpression"], js: "getter.v === 1", refused: true },

  // Patterns.
  {
    rows: ["syntax:ObjectPattern", "syntax:RestElement"],
    js: "(({ a, ...rest }) => a + Object.keys(rest).length)(s.pair) === 3",
  },
  {
    rows: ["syntax:ObjectPattern"],
    js: "(({ a: renamed, ['b']: other }) => renamed + other)(s.pair) === 3",
  },
  {
    rows: ["syntax:ArrayPattern", "syntax:RestElement"],
    js: "(([x, , z, ...r]) => x + z + r.length)([1, 2, 3, 4, 5]) === 6",
  },
  {
    rows: ["syntax:AssignmentPattern"],
    js: "(([x, y = 9]) => x + y)([1]) === 10 && (({ a, c = 5 }) => a + c)(s.pair) === 7 && ((a, b = a + 1) => a + b)(s.one) === 3 && ((a = 4) => a)(null) === null",
  },
  {
    rows: ["syntax:RestElement"],
    js: "((a, ...rest) => rest.length)(1, 2, 3) === 2 && ((...rest) => rest.length)() === 0",
  },

  // Literals.
  { rows: ["literal:string", "syntax:Literal"], js: "'a\\nb'.length === 3 && \"q\" === 'q'" },
  { rows: ["literal:number", "syntax:Literal"], js: "1.5 + 0x10 + 1e2 + 1_000 === 1117.5" },
  { rows: ["literal:boolean", "syntax:Literal"], js: "true !== false" },
  { rows: ["literal:null", "syntax:Literal"], js: "null === s.nothing" },
  { rows: ["literal:undefined"], js: "undefined === s.list[9] && undefined !== null" },
  { rows: ["literal:bigint"], js: "1n === 1n && 1n !== 2n && 0x10n === 16n && 1_000n === 1000n" },
  { rows: ["literal:bigint"], js: "2n + 3n === 5n && 2n - 3n === -1n && 4n * 5n === 20n" },
  {
    rows: ["literal:bigint"],
    js: "2n ** 200n === 1606938044258990275541962092341162602522202993782792835301376n && (-3n) ** 3n === -27n && 5n ** 0n === 1n",
  },
  {
    rows: ["literal:bigint"],
    js: "Number(2n ** 64n) === 18446744073709552000 && Number(9007199254740993n) === 9007199254740992 && Number(9007199254740995n) === 9007199254740996 && Number(-(2n ** 1100n)) === -1 / 0",
  },
  {
    rows: ["literal:bigint"],
    js: "BigInt(1e21) === 1000000000000000000000n && BigInt(-1180591620717411303424) === -1180591620717411303424n && 10n ** 30n > 1e29 && 10n ** 30n < 1e31 && 2n ** 1100n > 1.7976931348623157e308 && 2n ** 1100n < 1 / 0",
  },
  {
    rows: ["literal:bigint"],
    js: "`${10n ** 40n}` === '10000000000000000000000000000000000000000' && (10n ** 40n) / 3n === 3333333333333333333333333333333333333333n && -(10n ** 40n) % 7n === -4n",
  },
  {
    rows: ["literal:bigint"],
    js: "7n / 2n === 3n && -7n / 2n === -3n && 7n % 3n === 1n && -7n % 3n === -1n",
  },
  {
    rows: ["literal:bigint"],
    js: "1n < 2n && 2n >= 2n && 1n < 1.5 && 2n > 1.5 && 1 <= 1n && !(1n < NaN)",
  },
  {
    rows: ["literal:bigint"],
    js: "typeof 1n === 'bigint' && `${12n}` === '12' && String(-3n) === '-3'",
  },
  {
    rows: ["literal:bigint"],
    js: "BigInt(3) === 3n && BigInt('12') === 12n && BigInt(true) === 1n",
  },
  {
    rows: ["literal:bigint"],
    js: "Number(9n) === 9 && Number(-9n) === -9 && (0n ? 1 : 2) === 2 && (1n ? 1 : 2) === 1",
  },
  {
    rows: ["literal:bigint"],
    js: "9007199254740993n * 9007199254740993n === 81129638414606699710187514626049n",
  },
  { rows: ["literal:regex"], js: "/a/.test('a') && !/^b/.test('ab') && /^a.c$/.test('abc')" },
  {
    rows: ["literal:regex"],
    js: "`${/(\\d+)-(\\d+)/.exec('tel 12-345 x')}` === '12-345,12,345' && /x/.exec('abc') === null",
  },
  {
    rows: ["literal:regex"],
    js: "'a1b22c'.replace(/\\d+/g, '#') === 'a#b#c' && 'a1b22c'.replace(/(\\d)/, '[$1]') === 'a[1]b22c' && 'aXbxc'.split(/x/i).join('|') === 'a|b|c'",
  },
  {
    rows: ["literal:regex"],
    js: "`${'a1b22'.match(/\\d+/g)}` === '1,22' && 'abc'.search(/c/) === 2 && [...'a1b2'.matchAll(/[a-z](\\d)/g)].map((m) => m[1]).join('') === '12'",
  },
  {
    rows: ["literal:regex"],
    js: "/^(?<y>\\d{4})-(?<m>\\d\\d)$/.test('2024-02') && /(a|ab)(c|bcd)(d*)/.exec('abcd')[2] === 'bcd' && /(?<=\\$)\\d+/.exec('cost $42')[0] === '42' && new RegExp('a+', 'i').test('xAAy')",
  },
  { rows: ["literal:regex"], js: "/a/g.test('a')", refused: true },
  { rows: ["literal:regex"], js: "/\\p{L}/u.test('a')", refused: true },

  // Operators: one of each here, and every pairing of kinds in the matrix the test makes.
  { rows: ["binary:===", "syntax:BinaryExpression"], js: "s.one === 1 && !(s.one === s.two)" },
  { rows: ["binary:!==", "syntax:BinaryExpression"], js: "s.one !== 2 && !(s.one !== 1)" },
  { rows: ["binary:<"], js: "s.one < s.two && !(s.two < s.one) && 'a' < 'b'" },
  { rows: ["binary:<="], js: "s.one <= s.one && !(s.two <= s.one)" },
  { rows: ["binary:>"], js: "s.two > s.one && !(s.one > s.two)" },
  { rows: ["binary:>="], js: "s.two >= s.two && !(s.one >= s.two)" },
  {
    rows: ["binary:+"],
    js: "s.one + s.two === 3 && s.text + s.one === 'abc1' && s.one + s.text === '1abc'",
  },
  { rows: ["binary:-"], js: "s.one - s.two === -1" },
  { rows: ["binary:*"], js: "s.two * s.half === 1" },
  { rows: ["binary:/"], js: "s.one / s.two === 0.5" },
  { rows: ["binary:%"], js: "(s.two + 5) % 3 === 1 && (0 - 7) % 3 === -1" },
  {
    rows: ["binary:== null"],
    js: "s.nothing == null && s.list[9] == null && !(s.zero == null) && !(s.empty == null) && undefined == s.nothing",
  },
  { rows: ["binary:!= null"], js: "s.zero != null && !(s.nothing != null) && null != s.one" },
  { rows: ["binary:=="], js: "s.one == 1", refused: true },
  { rows: ["binary:!="], js: "s.one != 2", refused: true },
  { rows: ["binary:**"], js: "s.two ** 2 === 4", refused: true },
  { rows: ["binary:&"], js: "(s.one & 1) === 1", refused: true },
  { rows: ["binary:|"], js: "(s.one | 2) === 3", refused: true },
  { rows: ["binary:^"], js: "(s.one ^ 1) === 0", refused: true },
  { rows: ["binary:<<"], js: "s.one << 1 === 2", refused: true },
  { rows: ["binary:>>"], js: "s.two >> 1 === 1", refused: true },
  { rows: ["binary:>>>"], js: "s.two >>> 1 === 1", refused: true },
  { rows: ["binary:in"], js: "'a' in s.pair", refused: true },
  { rows: ["binary:instanceof"], js: "s.list instanceof Object", refused: true },
  {
    rows: ["logical:&&", "syntax:LogicalExpression"],
    js: "(s.one && s.zero && 'x') === 0 && (s.one && 'x') === 'x'",
  },
  {
    rows: ["logical:||", "syntax:LogicalExpression"],
    js: "(s.zero || s.empty || 'x') === 'x' && (s.zero || s.empty) === ''",
  },
  {
    rows: ["logical:??", "syntax:LogicalExpression"],
    js: "(s.zero ?? 5) === 0 && (s.nothing ?? 5) === 5 && (s.list[9] ?? 5) === 5",
  },
  {
    rows: ["unary:!", "syntax:UnaryExpression"],
    js: "!s.zero && !s.empty && !s.nothing && !!s.none && !!s.pair",
  },
  {
    rows: ["unary:-", "syntax:UnaryExpression"],
    js: "-s.one === s.less && -s.nothing === 0 && same(-s.zero, 0 * -1)",
  },
  {
    rows: ["unary:+", "syntax:UnaryExpression"],
    js: "+s.one === 1 && +s.flag === 1 && +s.nothing === 0 && same(+s.list[9], 0 / 0)",
  },
  { rows: ["unary:void", "syntax:UnaryExpression"], js: "void s.one === undefined" },
  {
    rows: ["unary:typeof"],
    js: "typeof s.one === 'number' && typeof s.text === 'string' && typeof s.flag === 'boolean' && typeof s.nothing === 'object' && typeof s.list === 'object' && typeof s.pair === 'object' && typeof undefined === 'undefined' && typeof inc === 'function' && typeof Math.abs === 'function'",
  },
  {
    rows: ["unary:delete"],
    js: "(() => { const o = { a: 1 }; delete o.a; return o.a === undefined; })()",
    refused: true,
  },
  { rows: ["unary:~"], js: "~s.zero === -1", refused: true },

  // What a list is asked.
  { rows: ["method:map"], js: "`${s.list.map((item, at) => item * at)}` === '0,1,4'" },
  { rows: ["method:filter"], js: "`${s.list.filter((item, at) => item > 1 && at > 0)}` === '2'" },
  {
    rows: ["method:flatMap"],
    js: "`${s.list.flatMap((item, at) => [item, [at]])}` === '3,0,1,1,2,2' && s.list.flatMap((item) => item).length === 3",
  },
  {
    rows: ["method:every"],
    js: "s.list.every((item) => item > 0) && !s.list.every((item, at) => at < 2) && s.none.every(() => false)",
  },
  {
    rows: ["method:some"],
    js: "s.list.some((item, at) => item === 2 && at === 2) && !s.none.some(() => true)",
  },
  {
    rows: ["method:find"],
    js: "s.list.find((item) => item < 3) === 1 && s.list.find((item, at) => at === 2) === 2 && s.list.find(() => false) === undefined",
  },
  {
    rows: ["method:reduce"],
    js: "s.list.reduce((sum, item) => sum + item, 0) === 6 && s.list.reduce((sum, item) => sum + item) === 6 && s.list.reduce((sum, item, at) => sum + at, '') === '012'",
  },
  // A callback is given the item, its place and the list, and nothing more.
  {
    rows: ["method:map", "method:filter", "method:flatMap"],
    js: "`${s.list.map((item, at, all) => all.length - item)}` === '0,2,1' && s.list.map((...given) => given.length)[0] === 3 && `${s.list.filter((item, at, all) => all.indexOf(item) === at)}` === '3,1,2' && `${s.list.flatMap((item, at, all) => all)}` === '3,1,2,3,1,2,3,1,2'",
  },
  {
    rows: ["method:every", "method:some"],
    js: "s.list.every((item, at, all) => all[at] === item) && !s.list.some((item, at, all) => all === undefined) && !s.list.some((...given) => given.length !== 3)",
  },
  {
    rows: ["method:find", "method:findIndex", "method:findLast", "method:findLastIndex"],
    js: "s.list.find((item, at, all) => all[at + 1] === 2) === 1 && s.list.findIndex((item, at, all) => all.length === 3) === 0 && s.list.findLast((item, at, all) => all.length === 3) === 2 && s.list.findLastIndex((item, at, all) => all.length === 3) === 2",
  },
  {
    rows: ["method:reduce"],
    js: "s.list.reduce((sum, item, at, all) => sum + all[at], 0) === 6 && s.list.reduce((sum, ...given) => sum + given.length, 0) === 9 && s.list.reduce((sum, item, at, all) => sum + all.length) === 9",
  },
  // The library hands some of its functions to the list's own, and calls the others itself.
  {
    rows: [
      "library:Array.map",
      "library:Array.some",
      "library:Array.every",
      "library:Array.filter",
    ],
    js: "Array.map(s.list, (...given) => given.length)[0] === 3 && Array.some(s.list, (...given) => given.length === 3) && Array.every(s.list, (...given) => given.length === 3) && Array.filter(s.list, (...given) => given.length === 2).length === 3",
  },
  {
    rows: ["method:includes"],
    js: "s.list.includes(2) && !s.list.includes(9) && s.words.includes('a') && [0 / 0].includes(0 / 0) && [0].includes(0 * -1)",
  },
  {
    rows: ["method:concat"],
    js: "`${s.list.concat([7], 8, [[9]])}` === '3,1,2,7,8,9' && s.list.concat().length === 3",
  },
  {
    rows: ["method:startsWith"],
    js: "s.text.startsWith('ab') && !s.text.startsWith('b') && s.text.startsWith('') && !s.empty.startsWith('a')",
  },
  {
    rows: ["method:endsWith"],
    js: "s.text.endsWith('bc') && !s.text.endsWith('b') && s.empty.endsWith('') && '😀!'.endsWith('!')",
  },
  {
    rows: ["method:text.includes"],
    js: "s.text.includes('b') && !s.text.includes('d') && s.empty.includes('') && !s.text.includes('ac')",
  },
  {
    rows: ["method:trim"],
    js: "' a b\\n'.trim() === 'a b' && '\\ufeff\\u00a0x\\u2028'.trim() === 'x' && '\\u0085x'.trim().length === 2 && ' x '.trimStart() === 'x ' && ' x '.trimEnd() === ' x' && s.empty.trim() === ''",
  },
  {
    rows: ["method:toLowerCase"],
    js: "'AbC'.toLowerCase() === s.text && 'İ'.toLowerCase().length === 2 && 'ΌΣΟΣ'.toLowerCase() === 'όσος' && s.empty.toLowerCase() === ''",
  },
  {
    rows: ["method:toUpperCase"],
    js: "s.text.toUpperCase() === 'ABC' && 'ß'.toUpperCase() === 'SS' && 'ŉ'.toUpperCase().length === 2 && 'ǆ'.toUpperCase() === 'Ǆ'",
  },
  {
    rows: ["method:length"],
    js: "s.list.length === 3 && s.text.length === 3 && s.none.length === 0 && '😀'.length === 2",
  },

  // The library, where what it gives can be told without running an effect.
  { rows: ["library:Math.abs"], js: "Math.abs(s.less) === 1 && Math.abs(-1 / 0) === 1 / 0" },
  { rows: ["library:Math.floor"], js: "Math.floor(-s.half) === -1 && Math.floor(1.9) === 1" },
  {
    rows: ["library:Math.ceil"],
    js: "Math.ceil(s.half) === 1 && same(Math.ceil(-s.half), 0 * -1)",
  },
  {
    rows: ["library:Math.round"],
    js: "Math.round(2.5) === 3 && Math.round(-2.5) === -2 && Math.round(0.49999999999999994) === 0",
  },
  { rows: ["library:Math.trunc"], js: "Math.trunc(-1.9) === -1 && Math.trunc(1.9) === 1" },
  {
    rows: ["library:Math.max"],
    js: "Math.max(s.one, s.two, s.less) === 2 && Math.max() === -1 / 0 && same(Math.max(1, 0 / 0), 0 / 0) && 1 / Math.max(0, 0 * -1) === 1 / 0 && 1 / Math.max(0 * -1, 0) === 1 / 0 && 1 / Math.max(0 * -1, 0 * -1) === -1 / 0",
  },
  {
    rows: ["library:Math.min"],
    js: "Math.min(s.one, s.two, s.less) === -1 && Math.min() === 1 / 0 && same(Math.min(1, 0 / 0), 0 / 0) && 1 / Math.min(0, 0 * -1) === -1 / 0 && 1 / Math.min(0 * -1, 0) === -1 / 0 && 1 / Math.min(0, 0) === 1 / 0",
  },
  {
    rows: ["library:Object.keys"],
    js: "`${Object.keys(s.pair)}` === 'b,a' && `${Object.keys({ b: 1, 2: 1, a: 1, 1: 1 })}` === '1,2,b,a' && Object.keys({}).length === 0",
  },
  { rows: ["library:Object.values"], js: "`${Object.values(s.pair)}` === '1,2'" },
  { rows: ["library:Object.entries"], js: "`${Object.entries(s.pair)}` === 'b,1,a,2'" },
  {
    rows: ["library:Array.isArray"],
    js: "Array.isArray(s.list) && !Array.isArray(s.pair) && !Array.isArray(s.text) && !Array.isArray(s.nothing)",
  },
  { rows: ["library:Array.of"], js: "`${Array.of(s.one)}` === '1'" },
  { rows: ["library:Array.make"], js: "`${Array.make(s.one, s.two)}` === '1,2'" },
  { rows: ["library:Array.empty"], js: "Array.empty().length === 0" },
  {
    rows: ["library:Array.head"],
    js: "Option.isSome(Array.head(s.list)) && Option.isNone(Array.head(s.none)) && Option.getOrNull(Array.head(s.list)) === 3",
  },
  {
    rows: ["library:Array.last"],
    js: "Option.getOrNull(Array.last(s.list)) === 2 && Option.isNone(Array.last(s.none))",
  },
  {
    rows: ["library:Array.fromOption"],
    js: "`${Array.fromOption(Option.some(s.one))}` === '1' && Array.fromOption(Option.none()).length === 0",
  },
  {
    rows: ["library:Array.map"],
    js: "`${Array.map(s.list, (item, at) => item + at)}` === '3,2,4'",
  },
  { rows: ["library:Array.filter"], js: "`${Array.filter(s.list, (item) => item > 1)}` === '3,2'" },
  {
    rows: ["library:Array.some", "library:Array.every"],
    js: "Array.some(s.list, (item) => item === 2) && Array.every(s.list, (item) => item > 0)",
  },
  {
    rows: ["library:Array.flatMap"],
    js: "`${Array.flatMap(s.list, (item) => [item, item])}` === '3,3,1,1,2,2'",
  },
  {
    rows: ["library:Array.reduce"],
    js: "Array.reduce(s.list, 0, (sum, item) => sum + item) === 6 && Array.reduce(s.list, '', (sum, item, at) => sum + at) === '012'",
  },
  {
    rows: ["library:Option.some", "library:Option.isSome"],
    js: "Option.isSome(Option.some(s.one)) && !Option.isSome(Option.none()) && Option.isSome(Option.some(null))",
  },
  {
    rows: ["library:Option.none", "library:Option.isNone"],
    js: "Option.isNone(Option.none()) && !Option.isNone(Option.some(s.zero))",
  },
  {
    rows: ["library:Option.fromNullishOr"],
    js: "Option.isNone(Option.fromNullishOr(s.nothing)) && Option.isNone(Option.fromNullishOr(s.list[9])) && Option.isSome(Option.fromNullishOr(s.zero))",
  },
  {
    rows: ["library:Option.fromNullOr"],
    js: "Option.isNone(Option.fromNullOr(s.nothing)) && Option.isSome(Option.fromNullOr(s.list[9])) && Option.isSome(Option.fromNullOr(s.empty))",
  },
  {
    rows: ["library:Option.fromUndefinedOr"],
    js: "Option.isNone(Option.fromUndefinedOr(s.list[9])) && Option.isSome(Option.fromUndefinedOr(s.nothing))",
  },
  {
    rows: ["library:Option.getOrUndefined"],
    js: "Option.getOrUndefined(Option.some(s.one)) === 1 && Option.getOrUndefined(Option.none()) === undefined",
  },
  {
    rows: ["library:Option.getOrNull"],
    js: "Option.getOrNull(Option.some(s.one)) === 1 && Option.getOrNull(Option.none()) === null",
  },
  {
    rows: ["library:Option.getOrElse"],
    js: "Option.getOrElse(Option.some(s.one), () => 5) === 1 && Option.getOrElse(Option.none(), () => 5) === 5",
  },
  {
    rows: ["library:Result.succeed", "library:Result.isSuccess"],
    js: "Result.isSuccess(Result.succeed(s.one)) && !Result.isSuccess(Result.fail(s.one))",
  },
  {
    rows: ["library:Array.contains"],
    js: "Array.contains(s.list, 3) && !Array.contains(s.list, 9) && Array.contains([{ a: [1], b: 2 }], { b: 2, a: [1] }) && Array.contains([0 / 0], 0 / 0) && Array.contains([0], -0) && !Array.contains([s.pair], { a: 2 })",
  },
  {
    rows: ["library:Array.append"],
    js: "Array.append(s.list, 4).length === 4 && Array.append(s.list, 4)[3] === 4 && s.list.length === 3",
  },
  {
    rows: ["library:Array.takeRight"],
    js: "`${Array.takeRight(s.list, 2)}` === '1,2' && Array.takeRight(s.list, 9).length === 3 && Array.takeRight(s.list, -1).length === 0 && `${Array.takeRight(s.list, 1.9)}` === '2' && Array.takeRight(s.list, 0 / 0).length === 0",
  },
  {
    // Under a name of the file's own, the module is the same one.
    rows: ["library:Array.dedupe"],
    js: "`${Array.dedupe([1, 1, 2, 1])}` === '1,2' && Arr.dedupe([{ a: 1, b: 2 }, { b: 2, a: 1 }]).length === 1 && Arr.dedupe(s.none).length === 0 && Arr.dedupe([0 / 0, 0 / 0]).length === 1 && Arr.dedupe([0, -0]).length === 1",
  },
  {
    rows: ["library:Predicate.isTagged"],
    js: "Predicate.isTagged({ _tag: 'a' }, 'a') && !Predicate.isTagged('a')({ _tag: 'b' }) && Predicate.isTagged('a')({ _tag: 'a' }) && !Predicate.isTagged(s.nothing, 'a') && !Predicate.isTagged('a')(s.one)",
  },
  // Optics: each line is what the real library gives.
  {
    rows: ["library:Optic.id", "library:Optic.get", "library:Optic.replace"],
    js: "at.key('pair').key('a').get(s) === 2 && Optic.get(s, at.key('one')) === 1 && Optic.get(at.key('one'))(s) === 1 && rec(at.key('pair').key('a').replace(9, s).pair) === 'b:1,a:9' && rec(Optic.replace(s.pair, at.key('z'), 5)) === 'b:1,a:2,z:5' && rec(Optic.replace(at.key('a'), 7)(s.pair)) === 'b:1,a:7' && s.pair.a === 2",
  },
  {
    rows: ["library:Optic.modify"],
    js: "at.key('one').modify(inc)(s).one === 2 && Optic.modify(s, at.key('pair').key('b'), inc).pair.b === 2 && Optic.modify(at.key('one'), inc)(s).one === 2 && `${at.key(1).modify(inc)(s.list)}` === '3,2,2'",
  },
  {
    // A kind by its tag: a write to another kind changes nothing.
    rows: ["library:Optic.getResult", "library:Optic.replaceResult"],
    js: "Result.isSuccess(at.tag('A').getResult({ _tag: 'A' })) && Result.isFailure(Optic.getResult({ _tag: 'B' }, at.tag('A'))) && rec(at.tag('A').key('n').replace(2, { _tag: 'B' })) === '_tag:B' && rec(at.tag('A').key('n').modify(inc)({ _tag: 'A', n: 1 })) === '_tag:A,n:2' && rec(at.tag('A').replace({ _tag: 'A', n: 2 }, { _tag: 'B' })) === '_tag:A,n:2' && Result.isSuccess(at.key('x').replaceResult(1, {})) && Result.isFailure(Optic.replaceResult({}, at.at('x'), 1))",
  },
  {
    rows: ["library:Optic.id"],
    js: "rec(at.optionalKey('a').replace(undefined, s.pair)) === 'b:1' && rec(at.optionalKey('a').replace(5, s.pair)) === 'b:1,a:5' && `${at.optionalKey(0).replace(undefined, s.list)}` === '1,2' && at.optionalKey('z').get(s.pair) === undefined && Result.isFailure(at.at('z').getResult(s.pair)) && rec(at.at('z').replace(1, s.pair)) === rec(s.pair) && rec(at.at('a').replace(1, s.pair)) === 'b:1,a:1'",
  },
  {
    rows: ["library:Optic.id"],
    js: "rec(at.pick(['a']).get(s.pair)) === 'a:2' && rec(at.pick(['a']).replace({ a: 9 }, s.pair)) === 'b:1,a:9' && rec(at.omit(['a']).get(s.pair)) === 'b:1' && rec(at.omit(['a']).replace({ b: 9 }, s.pair)) === 'a:2,b:9' && rec(at.key('pair').pick(['b']).modify((part) => ({ b: part.b + 1 }))(s).pair) === 'a:2,b:2'",
  },
  {
    rows: ["library:Optic.fromChecks"],
    js: "Result.isFailure(Optic.fromChecks(Schema.isGreaterThan(0)).getResult(s.zero)) && Result.isSuccess(Optic.fromChecks(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1)).getResult(s.one)) && at.check(Schema.isGreaterThan(0)).replace(s.less, 3) === -1 && Result.isFailure(at.refine((n) => n > 0).getResult(s.less)) && at.key('one').check(Schema.isGreaterThan(5)).modify(inc)(s).one === 1 && at.key('two').check(Schema.isGreaterThan(1)).modify(inc)(s).two === 3",
  },
  {
    rows: ["library:Optic.some", "library:Optic.none", "library:Optic.set"],
    js: "Option.isSome(Optic.set(s.one, Optic.some())) && Option.isNone(Optic.none().set(undefined)) && Result.isFailure(Optic.some().getResult(Option.none())) && Result.getOrElse(Optic.some().getResult(Option.some(s.two)), () => 0) === 2 && Result.isSuccess(Optic.none().getResult(Option.none())) && Option.getOrNull(Optic.some().modify(inc)(Option.some(s.one))) === 2 && Option.isNone(Optic.some().modify(inc)(Option.none())) && Optic.set(Optic.some())(s.one)._tag === 'Some'",
  },
  {
    rows: ["library:Optic.success", "library:Optic.failure"],
    js: "Result.isSuccess(Optic.success().set(s.one)) && Result.isFailure(Optic.failure().set(s.one)) && Result.getOrElse(Optic.success().getResult(Result.succeed(s.two)), () => 0) === 2 && Result.isFailure(Optic.success().getResult(Result.fail(s.one))) && Result.getOrElse(Optic.failure().getResult(Result.fail(s.two)), () => 0) === 2 && Result.isSuccess(Optic.success().replaceResult(s.one, Result.fail(s.two)))",
  },
  {
    rows: ["library:Optic.entries"],
    js: "`${Optic.entries().get(s.pair)}` === 'b,1,a,2' && rec(Optic.entries().set([['a', 1], ['b', 2], ['a', 3]])) === 'a:3,b:2' && rec(Optic.entries().modify((pairs) => pairs.filter(([, held]) => held > 1))(s.pair)) === 'a:2'",
  },
  {
    rows: ["library:Optic.makeIso", "library:Optic.makeLens"],
    js: "boxed.get({ v: s.one }) === 1 && boxed.set(s.two).v === 2 && at.key('box').compose(boxed).modify(inc)({ box: { v: 1 } }).box.v === 2 && head.get(s.list) === 3 && head.get(s.none) === 0 && `${head.replace(9, s.list)}` === '9,1,2' && `${at.key('list').compose(head).modify(inc)(s).list}` === '4,1,2' && head.replace(9, s.none).length === 0",
  },
  {
    rows: ["library:Optic.makePrism", "library:Optic.makeOptional"],
    js: "Result.isSuccess(even.getResult(s.two)) && Result.isFailure(even.getResult(s.one)) && even.set(s.one) === 1 && even.modify(inc)(s.two) === 3 && even.modify(inc)(s.one) === 1 && Result.getOrElse(firstOf.getResult(s.list), () => 0) === 3 && Result.isFailure(firstOf.getResult(s.none)) && `${firstOf.replace(9, s.list)}` === '9,1,2' && firstOf.replace(9, s.none).length === 0 && Result.isFailure(firstOf.replaceResult(9, s.none)) && `${at.key('list').compose(firstOf).modify(inc)(s).list}` === '4,1,2'",
  },
  {
    // Each thing in a list the inner optic leads into: the rest are left as they are.
    rows: ["library:Optic.getAll", "library:Optic.modifyAll"],
    js: "`${Optic.getAll(s, big)}` === '3,2' && `${Optic.getAll(big)(s)}` === '3,2' && `${big.modifyAll((n) => n * 10)(s).list}` === '30,1,20' && `${Optic.modifyAll(s, big, inc).list}` === '4,1,3' && `${big.replace([7, 8], s).list}` === '7,1,8' && `${big.replace([7], s).list}` === '3,1,2' && Optic.getAll({ list: [] }, big).length === 0 && `${Optic.getAll(s, at.key('list').forEach((n) => n))}` === '3,1,2' && Optic.getAll({ _tag: 'B' }, at.tag('A').key('list').forEach((n) => n)).length === 0",
  },
  {
    // An instance of a class is read and written through its fields, and made anew.
    rows: ["library:Schema.*"],
    js: "worth.get({ chip: new Chip({ worth: 1, color: 'red' }) }) === 1 && worth.modify(inc)({ chip: new Chip({ worth: 1, color: 'red' }) }).chip.worth === 2 && worth.replace(5, { chip: Chip.make({ worth: 1, color: 'red' }) }).chip._tag === 'Chip' && `${Object.keys(Schema.toIso(Chip).get(new Chip({ color: 'red', worth: 1 })))}` === '_tag,worth,color' && Schema.toIso(Bare).set({ a: 2 }).a === 2 && `${Object.keys(new Bare({ a: 1 }))}` === 'a' && at.key('chip').key('worth').get({ chip: new Chip({ worth: 3, color: 'red' }) }) === 3 && Schema.toIso(Schema.Struct({ a: Schema.Number })).get(s.pair).a === 2",
  },
  {
    rows: ["method:slice"],
    js: "`${s.list.slice(1)}` === '1,2' && `${s.list.slice(0, 2)}` === '3,1' && `${s.list.slice(-1)}` === '2' && s.list.slice(5).length === 0 && `${s.list.slice()}` === '3,1,2' && `${s.list.slice(1, -1)}` === '1' && s.list.slice(2, 1).length === 0",
  },
  {
    rows: ["library:Result.match", "library:Result.getOrElse"],
    js: "Result.match(Result.succeed(s.one), { onFailure: () => 0, onSuccess: (n) => n + 1 }) === 2 && Result.match(Result.fail(s.two), { onFailure: (n) => n + 1, onSuccess: () => 0 }) === 3 && Result.getOrElse(Result.succeed(s.one), () => 5) === 1 && Result.getOrElse(Result.fail(s.two), (n) => n + 5) === 7",
  },
  // A tagged union: its cases, what asks whether a value is one, and what picks by the tag.
  {
    rows: ["library:Schema.*"],
    js: "Shape.match(Shape.cases.Box.make({ side: s.two }), { Dot: () => 0, Box: (box) => box.side }) === 2 && Shape.match({ Dot: () => 5, Box: () => 6 })(Shape.cases.Dot.make({})) === 5",
  },
  {
    rows: ["library:Schema.*"],
    js: "Shape.matchOrElse(Shape.cases.Dot.make({}), { Box: () => 'box' }, (other) => other._tag) === 'Dot' && Shape.matchOrElse({ Box: () => 'box' }, () => 'other')({ _tag: 'Box', side: 1 }) === 'box'",
  },
  {
    rows: ["library:Schema.*"],
    js: "Shape.guards.Box({ _tag: 'Box', side: s.one }) && !Shape.guards.Box({ _tag: 'Box', side: s.zero }) && !Shape.guards.Box({ _tag: 'Box', side: s.half }) && !Shape.guards.Box({ _tag: 'Box' }) && !Shape.guards.Box({ _tag: 'Dot' }) && !Shape.guards.Dot(s.nothing) && Shape.guards.Dot({ _tag: 'Dot', more: 1 })",
  },
  {
    rows: ["library:Schema.*"],
    js: "Shape.isAnyOf(['Dot'])(Shape.cases.Dot.make({})) && !Shape.isAnyOf(['Dot'])({ _tag: 'Box', side: 1 }) && Shape.isAnyOf(['Dot', 'Box'])({ _tag: 'Box', side: 1 })",
  },
  // A guard holds a value to every check of its case, and not to its tag alone.
  {
    rows: ["library:Schema.*"],
    js: "!Named.guards.Tag({ _tag: 'Tag', name: 'a' }) && Named.guards.Tag({ _tag: 'Tag', name: 'ab' })",
  },
  // A union told apart by a field of its own name.
  {
    rows: ["library:Schema.*"],
    js: "Door.guards.Ajar({ status: 'Ajar', wide: 1, by: 'x' }) && !Door.guards.Ajar({ status: 'Ajar', wide: 1, by: '' }) && !Door.guards.Ajar({ status: 'Ajar', wide: 0, by: 'x' }) && !Door.guards.Ajar({ status: 'Ajar', by: 'x' }) && !Door.guards.Ajar({ _tag: 'Ajar', wide: 1, by: 'x' }) && Door.guards.Shut({ status: 'Shut' }) && !Door.guards.Shut({ status: 'Ajar' })",
  },
  {
    rows: ["library:Schema.*"],
    js: "Door.isAnyOf(['Shut'])({ status: 'Shut' }) && !Door.isAnyOf(['Shut'])({ _tag: 'Shut', status: 'Ajar', wide: 1, by: 'x' }) && Door.match({ status: 'Ajar', wide: 4, by: 'x' }, { Shut: () => 0, Ajar: (door) => door.wide }) === 4 && Door.match({ Shut: () => 0, Ajar: (door) => door.wide })({ status: 'Shut' }) === 0 && Door.matchOrElse({ status: 'Shut' }, { Ajar: () => 1 }, (door) => door.status) === 'Shut'",
  },
  // What `make` gives a field that is left out, or given as nothing, wherever it is.
  {
    rows: ["library:Schema.*"],
    js: "Door.cases.Shut.make({}).status === 'Shut' && Door.cases.Ajar.make({ by: 'x' }).wide === 3 && Door.cases.Ajar.make({ by: 'x', wide: undefined }).wide === 3 && Door.cases.Ajar.make({ by: 'x', wide: 5 }).wide === 5 && `${Object.keys(Door.cases.Ajar.make({ by: 'x' }))}` === 'status,wide,by'",
  },
  {
    rows: ["library:Schema.*"],
    js: "Hall.make({ door: { status: 'Ajar', by: 'x' }, more: [{ status: 'Ajar', by: 'y' }, { status: 'Shut' }], last: null }).door.wide === 3 && Hall.make({ door: { status: 'Shut' }, more: [{ status: 'Ajar', by: 'y' }], last: { status: 'Ajar', by: 'z' } }).more[0].wide === 3 && Hall.make({ door: { status: 'Shut' }, more: [], last: { status: 'Ajar', by: 'z' } }).last.wide === 3",
  },
  // One worked out as it is made is not read: a clock, or a random id.
  { rows: ["library:Schema.*"], js: "Timed.make({}).at === 1", refused: true },
  { rows: ["library:Schema.*"], js: "Timed.make({ at: 2 }).at === 2" },
  // What a schema is asked that gives no schema is run or not run: it does not come back as
  // the function that was called.
  {
    rows: ["library:Schema.*"],
    js: "Schema.decodeUnknownSync(Schema.NumberFromString.check(Schema.isGreaterThan(0)))('1') === 1",
    refused: true,
  },
  {
    rows: ["library:Schema.*"],
    js: "Option.isSome(Schema.decodeUnknownOption(Schema.String.check(Schema.isLowercased()))('\\u00e9'))",
    refused: true,
  },
  {
    rows: ["library:Schema.*"],
    js: "Schema.is(Schema.Number.check(Schema.isMultipleOf(0.5)))(1.5)",
    refused: true,
  },
  // A value the schema refuses fails with the schema's error, which is not made here, and
  // what the library made holds keys a record is not followed over.
  {
    rows: ["library:Schema.*"],
    js: "Result.isFailure(Schema.decodeUnknownResult(Schema.String)(1))",
    refused: true,
  },
  {
    rows: ["library:Schema.*"],
    js: "Option.isSome(Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))(Option.some(1)))",
    refused: true,
  },
  {
    rows: ["library:Schema.*"],
    js: "Schema.decodeUnknownSync(Schema.Number)(1, { errors: 'all' }) === 1",
    refused: true,
  },
  {
    // `make` gives the tag, keeps the order the schema declares, and drops what it does not.
    rows: ["library:Schema.*"],
    js: "Pin.make({ at: s.one })._tag === 'Pin' && `${Object.keys(Pin.make({ note: 'n', at: s.one, more: 1 }))}` === '_tag,at,note' && `${Object.keys(Shape.cases.Dot.make({}))}` === '_tag'",
  },
  {
    rows: ["library:Result.fail", "library:Result.isFailure"],
    js: "Result.isFailure(Result.fail(s.one)) && !Result.isFailure(Result.succeed(s.one))",
  },
];
