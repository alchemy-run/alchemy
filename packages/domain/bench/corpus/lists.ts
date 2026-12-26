// Writes a model whose state is a list, with rules of it nobody tuned the prover to: what each
// asks of the list, and what the handlers do with it, is picked at random from a seed. The same
// seed writes the same file. Most of the rules are false, and some hold for no good reason.
//
// None is known to be true: whoever uses one runs the model's own code, and holds what was
// proved to what it did.

export const random = (seed: number) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
/** A model of one aggregate that holds a list, with fourteen rules of it picked at random. */
export const generateLists = (seed: number): string => {
  const n = random(seed);
  const pick = <T>(x: ReadonlyArray<T>): T => x[Math.floor(n() * x.length)]!;
  let v = 0;
  const kinds = seed % 2 === 0;
  const O = kinds ? ", o: e.on ? null : e.m" : "";
  const num = (x: string) =>
    pick([
      `${x}.n`,
      `${x}.m`,
      `${x}.n + ${x}.m`,
      `${x}.n * 2`,
      `(${x}.on ? ${x}.n : 0)`,
      `(${x}.n - ${x}.m)`,
      "1",
      "2",
      ...(kinds ? [`(${x}.o ?? 2)`, `(${x}.o === null ? ${x}.n : ${x}.o)`] : []),
    ]);
  const p = (x: string, d: number): string => {
    const k = pick([
      "cmp",
      "cmp",
      "cmp",
      "on",
      "key",
      "and",
      "or",
      "not",
      ...(d > 0 ? ["nest", "nest"] : []),
    ]);
    if (k === "cmp")
      return `${num(x)} ${pick(["<", "<=", ">", "===", "!=="])} ${pick(["0", "1", "2", "3", `${x}.m`, "s.top"])}`;
    if (k === "on") return `${x}.on`;
    if (k === "key") return `${x}.k ${pick(["===", "!=="])} ${pick(['"a"', '"b"', "s.last"])}`;
    if (k === "and") return `(${p(x, 0)} && ${p(x, 0)})`;
    if (k === "or") return `(${p(x, 0)} || ${p(x, 0)})`;
    if (k === "not") return `!(${p(x, 0)})`;
    const y = `y${v++}`;
    const like = pick([
      `${y}.k === ${x}.k`,
      `${y}.n === ${x}.n`,
      `${y}.n > ${x}.n`,
      `${y}.k !== ${x}.k`,
    ]);
    return pick([
      `s.xs.filter((${y}) => ${like}).length ${pick(["===", "<=", ">"])} ${pick(["0", "1", "2"])}`,
      `s.xs.some((${y}) => ${like} && ${p(y, 0)})`,
      `s.xs.every((${y}) => ${like} || ${p(y, 0)})`,
    ]);
  };
  const list = (): string => {
    const x = `x${v++}`;
    return pick([
      "s.xs",
      "s.xs",
      `s.xs.filter((${x}) => ${p(x, 0)})`,
      `s.xs.map((${x}) => ({ ...${x}, n: ${num(x)} }))`,
      `s.xs.map((${x}) => (${p(x, 0)} ? { ...${x}, m: ${num(x)} } : ${x}))`,
      `[...s.xs.filter((${x}) => ${p(x, 0)}), ...s.xs]`,
    ]);
  };
  const count = (): string => {
    const x = `x${v++}`;
    const l = list();
    return pick([
      `${l}.length`,
      `${l}.filter((${x}) => ${p(x, 1)}).length`,
      `${l}.reduce((t, ${x}) => t + ${num(x)}, 0)`,
      `${l}.reduce((t, ${x}) => (${p(x, 0)} ? t + ${num(x)} : t), 0)`,
      "s.count",
      "s.sum",
    ]);
  };
  const truth = (d: number): string => {
    const x = `x${v++}`;
    const l = list();
    return pick([
      () => `${l}.every((${x}) => ${p(x, 1)})`,
      () => `${l}.some((${x}) => ${p(x, 1)})`,
      () => `${count()} ${pick(["<=", "<", ">=", "==="])} ${pick([count(), count(), "0", "3"])}`,
      () =>
        `(${l}.find((${x}) => ${p(x, 0)})?.n ?? 0) ${pick([">=", "<=", "==="])} ${pick(["0", "s.top", "3"])}`,
      () =>
        `s.xs.length === 0 || ${pick(["s.xs[0]!", "s.xs.at(-1)!", `s.xs[s.xs.length - 1]!`])}.n ${pick([">=", "<="])} ${pick(["0", "s.top", "s.xs[0]!.n"])}`,
      ...(d > 0
        ? [
            () => `(!(${truth(0)}) || ${truth(0)})`,
            () => `(${truth(0)}) === (${truth(0)})`,
            () => `(${truth(0)} && ${truth(0)})`,
          ]
        : []),
    ])();
  };
  const loop = () => {
    const x = `x${v++}`;
    const l = pick(["s.xs", "s.xs", list()]);
    return `{ let t = 0; let any = ${pick(["false", "true"])}; const kept: Array<number> = []; for (const ${x} of ${l}) { ${pick(["", `if (${p(x, 0)}) continue;`, `if (${p(x, 0)}) return ${pick(["true", "false"])};`])} ${pick(["", `if (${p(x, 0)}) any = ${pick(["true", "false"])};`])} t += ${num(x)}; ${pick(["", `if (${p(x, 1)}) kept.push(${num(x)});`, `kept.push(${num(x)});`])} } return ${pick([`t ${pick([">=", "==="])} ${count()}`, `any === ${truth(0)}`, `kept.length ${pick(["<=", "==="])} ${count()}`, `kept.every((k) => k ${pick([">=", ">", "<"])} ${pick(["0", "1", "3", "s.top"])})`, `t >= 0 || !any`])}; }`;
  };
  const rules = Array.from(
    { length: 14 },
    (_, i) => `    R${i}: (s) => ${i % 4 === 3 ? loop() : truth(1)},`,
  );
  const drop = pick(["x.k !== e.k", "x.n !== e.n", "x.k !== e.k || x.on", "x.n <= e.n"]);
  const change = pick([
    "{ ...x, on: true }",
    "{ ...x, n: e.n }",
    "{ ...x, on: !x.on, m: e.n }",
    kinds ? "{ ...x, o: null }" : "{ k: e.k, n: x.m, m: x.n, on: x.on }",
  ]);
  const guard = pick([
    "true",
    "s.xs.every((x) => x.k !== c.k)",
    "!s.xs.some((x) => x.n === c.n)",
    "s.xs.length < 3",
    "s.xs.filter((x) => x.k === c.k).length < 2",
    "c.n <= s.top",
  ]);
  const keep = `{ count: ${pick(["xs.length", "s.count"])}, sum: ${pick(["xs.reduce((t, x) => t + x.n, 0)", "s.sum"])} }`;
  return `import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
const N = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }));
${kinds ? `const X = Schema.Struct({ k: Schema.String, n: N, m: N, on: Schema.Boolean, o: Schema.NullOr(N) });` : `const X = Schema.Struct({ k: Schema.String, n: N, m: N, on: Schema.Boolean });`}
const f = { k: Schema.String, n: N, m: N, on: Schema.Boolean };
export class Put extends Domain.Event("Put", f) {}
export class Dropped extends Domain.Event("Dropped", { k: Schema.String, n: N }) {}
export class Changed extends Domain.Event("Changed", { k: Schema.String, n: N }) {}
export class DoPut extends Domain.Command("DoPut", { input: { id: Schema.String, ...f }, events: [Put] }) {}
export class DoDrop extends Domain.Command("DoDrop", { input: { id: Schema.String, k: Schema.String, n: N }, events: [Dropped] }) {}
export class DoChange extends Domain.Command("DoChange", { input: { id: Schema.String, k: Schema.String, n: N }, events: [Changed] }) {}
export class F extends Domain.Aggregate("F", {
  id: Schema.String,
  state: Schema.Struct({ xs: Schema.Array(X), top: N, last: Schema.String, count: Schema.Int, sum: Schema.Int }),
  initial: { xs: [], top: 0, last: "", count: 0, sum: 0 },
  invariants: {
${rules.join("\n")}
  },
  commands: [DoPut, DoDrop, DoChange],
  keyOf: (c) => c.id,
  decide: {
    DoPut: (s, c) => (${guard} ? [new Put({ k: c.k, n: c.n, m: c.m, on: c.on })] : []),
    DoDrop: (s, c) => { const x = s.xs.find((x) => x.k === c.k); return x ? [new Dropped({ k: x.k, n: ${pick(["x.n", "c.n"])} })] : []; },
    DoChange: (s, c) => (s.xs.some((x) => x.k === c.k) ? [new Changed({ k: c.k, n: c.n })] : []),
  },
  evolve: {
    Put: (s, e) => { const xs = ${pick([`[...s.xs, { k: e.k, n: e.n, m: e.m, on: e.on${O} }]`, `[{ k: e.k, n: e.n, m: e.m, on: e.on${O} }, ...s.xs]`])}; return { xs, top: ${pick(["e.n > s.top ? e.n : s.top", "e.n", "s.top"])}, last: e.k, ...${keep} }; },
    Dropped: (s, e) => { const xs = s.xs.filter((x) => ${drop}); return { ...s, xs, ...${keep} }; },
    Changed: (s, e) => { const xs = s.xs.map((x) => (x.k === e.k ? ${change} : x)); return { ...s, xs, ...${keep} }; },
  },
}) {}
export class M extends Domain.Model("M", { aggregates: [F] }) {}
export class MApi extends Domain.Api("MApi", { model: M, commands: ["DoPut", "DoDrop", "DoChange"], views: [], streams: [], queries: [] }) {}
`;
};
