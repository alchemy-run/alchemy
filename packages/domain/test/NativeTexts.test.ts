import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { random } from "../bench/corpus/lists.ts";

// What a proof says of a text it does not know is what JavaScript does with one.

const scratch = new URL("./fixtures/.lists/", import.meta.url);

const check = (file: URL, model: string) =>
  Effect.gen(function* () {
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, never>;
    const report = yield* Native.check(module[model]!, {
      source: file,
      apis: [module[`${model}Api`]!],
      cache: false,
      limit: 100_000,
    });
    expect(report.refuted ?? []).toEqual([]);
    expect(report.unread ?? []).toEqual([]);
    return Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
  });

it.effect(
  "every rule of a tag is proved, and every rule of a slip is broken",
  () =>
    Effect.gen(function* () {
      const rules = yield* check(new URL("./fixtures/Texts.model.ts", import.meta.url), "Texts");
      const holds = (name: string) => name.startsWith("Tag.") || name === "Mark.IsNotBoth";
      for (const [name, standing] of Object.entries(rules))
        expect([name, standing]).toEqual([name, holds(name) ? "proved" : "broken"]);
      expect(Object.keys(rules)).toHaveLength(36);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

/** Texts with what a solver could read otherwise in them, and letters of two halves. */
const PIECES = ["a", "b", "ab", " ", ",", "-", '"', "\\", "\\u{41}", "\n", "é", "￿", "😀", "𝒳"];

/** Half of a letter that is two, without the other. */
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Calls written at random, each with the answer JavaScript gives. */
const calls = (seed: number, count: number) => {
  const dice = random(seed);
  const pick = <A>(from: ReadonlyArray<A>): A => from[Math.floor(dice() * from.length)]!;
  const text = () => Array.from({ length: Math.floor(dice() * 4) }, () => pick(PIECES)).join("");
  const place = () => Math.floor(dice() * 10) - 4;
  const made: Array<{ held: string; call: string; answer: string }> = [];
  while (made.length < count) {
    const held = text();
    const other = dice() < 0.5 && held !== "" ? held.slice(0, 1 + Math.floor(dice() * 3)) : text();
    const said = JSON.stringify(other);
    const call = pick([
      () => `t.length`,
      () => `t[${place()}]`,
      () => `t.at(${place()})`,
      () => `t.charAt(${place()})`,
      () => `t.slice(${place()})`,
      () => `t.slice(${place()}, ${place()})`,
      () => `t.substring(${place()}, ${place()})`,
      () => `t.indexOf(${said})`,
      () => `t.indexOf(${said}, ${place()})`,
      () => `t.startsWith(${said})`,
      () => `t.endsWith(${said})`,
      () => `t.includes(${said})`,
      () => `${said}.startsWith(t)`,
      () => `t < ${said}`,
      () => `t >= ${said}`,
      () => `t + ${place()} + ${said}`,
      () => `\`\${t}:\${t.length}\``,
      () => `[t, ${place()}, null].join(${said})`,
      () => `t.concat(${said}, t)`,
    ])();
    const answer = new Function("t", `return ${call}`)(held) as unknown;
    // Half a letter alone is no text the engine holds.
    const whole = [other, answer].every((one) => typeof one !== "string" || !HALF.test(one));
    if (whole)
      made.push({
        held,
        call,
        answer: answer === undefined ? "undefined" : JSON.stringify(answer),
      });
  }
  return made;
};

for (const seed of Array.from({ length: 24 }, (_, at) => at + 1))
  it.effect(
    `what JavaScript answers of a text is proved, and nothing else is: ${seed}`,
    () =>
      Effect.gen(function* () {
        const rules = calls(seed, 8).flatMap(({ held, call, answer }, at) => {
          const where = `t !== ${JSON.stringify(held)}`;
          return [
            `Is${at}: ({ t }) => ${where} || (${call}) === ${answer},`,
            `IsNot${at}: ({ t }) => ${where} || (${call}) !== ${answer},`,
          ];
        });
        const model = `
import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
export class Said extends Domain.Event("Said", { t: Schema.String }) {}
export class Say extends Domain.Command("Say", {
  input: { id: Schema.String, t: Schema.String }, events: [Said],
}) {}
export class Word extends Domain.Aggregate("Word", {
  id: Schema.String,
  state: Schema.Struct({ t: Schema.String }),
  initial: { t: "none of them" },
  commands: [Say],
  keyOf: (cmd) => cmd.id,
  decide: { Say: (_word, cmd) => [new Said({ t: cmd.t })] },
  evolve: { Said: (_word, event) => ({ t: event.t }) },
  invariants: {
    ${rules.join("\n    ")}
  },
}) {}
export class Words extends Domain.Model("Words", { aggregates: [Word] }) {}
export class WordsApi extends Domain.Api("WordsApi", { model: Words, commands: ["Say"] }) {}
`;
        fs.mkdirSync(scratch, { recursive: true });
        const file = new URL(`Words${seed}.model.ts`, scratch);
        fs.writeFileSync(file, model);
        const stands = yield* check(file, "Words");
        for (const rule of rules) {
          const name = rule.slice(0, rule.indexOf(":"));
          if (name.startsWith("IsNot"))
            expect([rule, stands[`Word.${name}`]]).not.toEqual([rule, "proved"]);
          else expect([rule, stands[`Word.${name}`]]).toEqual([rule, "proved"]);
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
