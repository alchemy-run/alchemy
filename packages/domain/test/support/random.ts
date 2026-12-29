/** Numbers from a seed, the same ones each time. */
export const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * An expression over a state of `FIELDS` (`proofs.ts`), written at random. What it is made
 * of is what a proof has to get right and a small model seldom asks: what a function closed
 * over, the place an item is at, what a list not known holds, a sum that rounds.
 */
export const randomExpression = (next: () => number): string => {
  const pick = <A>(from: ReadonlyArray<A>): A => from[Math.floor(next() * from.length)]!;
  // Few fields to an expression, so that it says something of how they go together.
  const [whole, real] = [pick(["s.x", "s.y"]), pick(["s.a", "s.b"])];
  const small = () => pick(["0", "1", "2", "3", "5", "(-1)", "10"]);
  const word = () => pick(['"a"', '"b"', '""', '"\\\\"', '"\\\\u{61}"', '"-1"', '"😀"']);
  let depth = 0;
  const down = <A>(make: () => A): A => {
    depth++;
    try {
      return make();
    } finally {
      depth--;
    }
  };
  const compare = () => pick(["<", "<=", ">", ">=", "===", "!=="]);
  /** A truth of an item `i` at the place `at`, reading what is round it too. */
  const ofItem = (): string =>
    pick([
      () => `i ${compare()} ${small()}`,
      () => `i ${compare()} ${small()}`,
      () => `i ${compare()} ${whole}`,
      () => `at ${compare()} ${small()}`,
      () => `at === undefined`,
      () => `i % 2 === ${pick(["0", "1"])}`,
    ])();
  const called = (test: string) => `(${test.includes("at") ? "i, at" : "i"}) => ${test}`;
  const list = (): string =>
    pick([
      () => "s.items",
      () => "s.items",
      () => `[...s.items, ${small()}]`,
      () => `[${number()}, ${number()}]`,
      () => `s.items.filter(${called(ofItem())})`,
      () => `s.items.filter(over(${small()}))`,
      () => `s.items.filter(later(${small()}))`,
      () => `s.items.concat([${small()}])`,
    ])();
  const number = (): string => {
    if (depth > 2) return pick([whole, whole, small(), real]);
    return down(
      pick([
        () => whole,
        () => real,
        () => `(${number()} ${pick(["+", "-", "*"])} ${number()})`,
        () => `(${number()} ${pick(["+", "-", "*"])} ${small()})`,
        () => `(${whole} % ${pick(["2", "3"])})`,
        () => `(-${number()})`,
        () => `Math.${pick(["max", "min"])}(${number()}, ${number()})`,
        () => `Math.abs(${number()})`,
        () => `(${truth()} ? ${number()} : ${number()})`,
        () => `${list()}.length`,
        () => `${list()}.reduce((sum, i) => sum + i, ${small()})`,
        () => `s.reals.reduce((sum, i) => sum + i, ${pick(["0", "0.1", "1"])})`,
        () => `[...s.reals, ${real}].reduce((sum, i) => sum + i, 0)`,
        () => `[${real}, ...s.reals].reduce((sum, i) => sum + i, 0)`,
        () => `above(s.items, ${small()})`,
        () => `scaled(s.items, ${small()})`,
        () => `(s.gone ?? ${small()})`,
        () => `[${number()}, ${number()}].map((i, at) => i + at)[${pick(["0", "1"])}]`,
      ]),
    );
  };
  const text = (): string => {
    if (depth > 2) return pick(["s.name", word()]);
    return down(
      pick([
        () => "s.name",
        () => "s.name",
        word,
        () => `(s.note ?? ${word()})`,
        () => `\`\${${text()}}\${${text()}}\``,
        () => `\`\${${number()}}\``,
        () => `(${text()} + ${text()})`,
        () => `(${truth()} ? ${text()} : ${text()})`,
        () => `branch(${number()})`,
        () => `falls(${whole})`,
      ]),
    );
  };
  const truth = (): string => {
    if (depth > 2) return pick(["s.flag", `${whole} ${compare()} ${small()}`]);
    return down(
      pick([
        () => `(${number()} ${compare()} ${number()})`,
        () => `(${number()} ${compare()} ${number()})`,
        () => `(${text()} ${pick(["===", "!=="])} ${text()})`,
        () => `(${truth()} ${pick(["&&", "||"])} ${truth()})`,
        () => `!${truth()}`,
        () => `${text()}.${pick(["startsWith", "endsWith", "includes"])}(${word()})`,
        () => `${list()}.${pick(["every", "some"])}(${called(ofItem())})`,
        () => `(anyAbove(s.items, ${small()}) === anyAbove(s.items, ${small()}))`,
        () => `(above(s.items, ${small()}) ${compare()} above(s.items, ${small()}))`,
        () => `(tally(s.words, "paid") ${compare()} tally(s.words, "open"))`,
        () => `(s.note === undefined)`,
      ]),
    );
  };
  return pick([number, text, truth, truth])();
};
