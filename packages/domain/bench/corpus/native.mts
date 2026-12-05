import { readFileSync } from "node:fs";
// Checks the generated models with the native engine, and holds what it finds against
// what the corpus's baseline says of each rule: a rule that was proved must not break,
// and a rule a real run broke should.
//   node native.mts [first] [last] [depth]
import * as Native from "@alchemy.run/domain/Native";
import * as Effect from "effect/Effect";
import { generate } from "./gen.ts";

const [first = 1, last = 40, depth = 3] = process.argv.slice(2).map(Number);
const baseline = JSON.parse(readFileSync(new URL("./baseline.json", import.meta.url), "utf8"));
let states = 0;
let millis = 0;
let transitions = 0;
const tally = {
  agrees: 0,
  "breaks a proved rule": 0,
  "finds what the search to a depth missed": 0,
  "misses what a real run broke": 0,
  // What the native engine proves, and how the verifier and the real runs see each.
  "proves natively": 0,
  "proves natively what the verifier left open": 0,
  "proves natively what a real run broke": 0,
  unread: 0,
};
for (let seed = first; seed <= last; seed++) {
  const { meta } = generate(seed);
  const file = new URL(`./generated/${meta.model}.model.ts`, import.meta.url).pathname;
  const module: any = await import(file);
  const report = await Effect.runPromise(
    Native.check(module[meta.model], {
      source: file,
      apis: [module[`${meta.model}Api`]],
      depth,
      limit: 4_000_000,
      scope: { ids: ["a", "b"], numbers: [1, 2, 60] },
    }).pipe(
      Effect.catchTag("NativeError", (error) => Effect.succeed({ failed: error.reason } as const)),
    ),
  );
  if ("failed" in report) {
    tally.unread++;
    console.log(`${meta.model}: ${report.failed.slice(0, 200)}`);
    continue;
  }
  states += report.states;
  millis += report.millis;
  transitions += report.transitions;
  const was = baseline.models.find((each: any) => each.model === meta.model);
  const notes: Array<string> = [];
  for (const rule of report.rules) {
    const before = was?.rules.find((each: any) => each.name === rule.name);
    if (!before) continue;
    if (rule.standing === "proved") {
      tally["proves natively"]++;
      if (before.standing !== "proved") tally["proves natively what the verifier left open"]++;
      if (before.run || before.standing === "wrong" || before.standing === "broken") {
        tally["proves natively what a real run broke"]++;
        notes.push(`NATIVE PROOF OF A BROKEN RULE ${rule.name}`);
      }
    }
    if (rule.standing === "broken" && before.standing === "proved") {
      tally["breaks a proved rule"]++;
      notes.push(`PROVED BUT BREAKS ${rule.name}: ${(rule.trace ?? []).join(" ; ").slice(0, 260)}`);
    } else if (rule.standing === "broken" && before.standing === "checked")
      tally["finds what the search to a depth missed"]++;
    else if (rule.standing !== "broken" && before.run) {
      tally["misses what a real run broke"]++;
      notes.push(`missed ${rule.name}: ${before.run.slice(0, 6).join(" ; ").slice(0, 200)}`);
    } else tally.agrees++;
  }
  console.log(
    `${meta.model}: ${report.states} states in ${report.millis}ms${report.complete ? "" : " (limit)"}${report.unread?.length ? ` UNREAD ${report.unread[0]}` : ""}`,
  );
  for (const note of notes) console.log(`   ${note}`);
}
console.log(JSON.stringify(tally));
console.log(
  `${states} states and ${transitions} transitions in ${millis}ms: ${Math.round((1000 * states) / millis)} states a second`,
);
