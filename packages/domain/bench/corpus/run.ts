// Measures the verifier on models written at random, which nobody tuned it to.
//
//   pnpm bench:corpus              seeds 1 to 40, against bench/corpus/baseline.json
//   pnpm bench:corpus 1 200        seeds 1 to 200
//   pnpm bench:corpus --keep       keep the result as the baseline
//   CORPUS_SECONDS=300             how long one model may take (default 180)
//
// Each rule of each model is put in one of these:
//
// - wrong    proved, and a real run broke it. The proof is wrong: this must be 0.
// - proved   proved, and no run broke it.
// - open     no run broke it and no search did, and it is not proved: a true rule, as far
//            as anything can tell, that the prover does not reach.
// - broken   a search broke it.
// - missed   a real run broke it, and the search did not: it is false further on than the search looks.
//
// Coverage is proved of proved and open: of the rules that look true, how many are proved.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

interface Judged {
  readonly seed: number;
  readonly model: string;
  readonly features: ReadonlyArray<string>;
  readonly millis: number;
  readonly failed?: string;
  readonly simFailures?: ReadonlyArray<string>;
  readonly disagreements?: ReadonlyArray<string>;
  readonly rules: ReadonlyArray<{
    readonly name: string;
    readonly shape: string;
    readonly standing: string;
    readonly run?: ReadonlyArray<string>;
    readonly why?: string;
  }>;
}

type Verdict = "wrong" | "proved" | "open" | "broken" | "missed" | "unseen";

const verdict = (rule: Judged["rules"][number]): Verdict =>
  rule.standing === "proved"
    ? rule.run
      ? "wrong"
      : "proved"
    : rule.standing === "broken"
      ? "broken"
      : rule.standing === "checked"
        ? rule.run
          ? "missed"
          : "open"
        : "unseen";

const seconds = Number(process.env.CORPUS_SECONDS ?? 180);

const judge = (seed: number): Promise<Judged | string> =>
  new Promise((done) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        "--max-old-space-size=8192",
        resolve(here, "judge.ts"),
        String(seed),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal === "SIGKILL") return done(`over ${seconds}s`);
      const line = out.trim().split("\n").at(-1) ?? "";
      if (code !== 0 || !line.startsWith("{"))
        return done(
          err
            .trim()
            .split("\n")
            .find((text) => /Error/.test(text)) ?? `exit ${code}`,
        );
      done(JSON.parse(line));
    });
  });

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const numbers = args.filter((arg) => !arg.startsWith("--")).map(Number);
const first = numbers[0] ?? 1;
const last = numbers[1] ?? 40;

interface Results {
  readonly models: ReadonlyArray<Judged | { readonly seed: number; readonly failed: string }>;
}

const baselineFile = resolve(here, "baseline.json");
const baseline: Results | undefined = (() => {
  try {
    return JSON.parse(readFileSync(baselineFile, "utf8"));
  } catch {
    return undefined;
  }
})();

const models: Array<Judged | { readonly seed: number; readonly failed: string }> = [];
for (let seed = first; seed <= last; seed++) {
  const judged = await judge(seed);
  if (typeof judged === "string") {
    models.push({ seed, failed: judged });
    process.stderr.write(`G${seed}: ${judged}\n`);
    continue;
  }
  models.push(judged);
  const counts: Record<string, number> = {};
  for (const rule of judged.rules) counts[verdict(rule)] = (counts[verdict(rule)] ?? 0) + 1;
  process.stderr.write(
    `G${seed}: ${(judged.millis / 1000).toFixed(1)}s ${Object.entries(counts)
      .map(([name, count]) => `${name} ${count}`)
      .join(
        ", ",
      )}${judged.failed ? ` FAILED ${judged.failed.slice(0, 200)}` : ""}  [${judged.features.join(", ")}]\n`,
  );
}

const judged = models.filter((each): each is Judged => "rules" in each);
const tally = (
  of: (model: Judged, rule: Judged["rules"][number]) => ReadonlyArray<string>,
): Map<string, Record<Verdict, number>> => {
  const made = new Map<string, Record<Verdict, number>>();
  for (const model of judged)
    for (const rule of model.rules)
      for (const key of of(model, rule)) {
        const row = made.get(key) ?? {
          wrong: 0,
          proved: 0,
          open: 0,
          broken: 0,
          missed: 0,
          unseen: 0,
        };
        row[verdict(rule)]++;
        made.set(key, row);
      }
  return made;
};
const percent = (row: Record<Verdict, number>) =>
  row.proved + row.open === 0
    ? "   -"
    : `${Math.round((100 * row.proved) / (row.proved + row.open))}%`.padStart(4);
const table = (title: string, rows: Map<string, Record<Verdict, number>>): Array<string> => [
  "",
  `${title.padEnd(40)}${"covered".padStart(8)}${"proved".padStart(8)}${"open".padStart(6)}${"broken".padStart(8)}${"missed".padStart(8)}${"wrong".padStart(7)}`,
  ...[...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, row]) =>
        `${key.padEnd(40)}${percent(row).padStart(8)}${String(row.proved).padStart(8)}${String(row.open).padStart(6)}${String(row.broken).padStart(8)}${String(row.missed).padStart(8)}${String(row.wrong).padStart(7)}`,
    ),
];

const all = tally(() => ["every rule"]).get("every rule") ?? {
  wrong: 0,
  proved: 0,
  open: 0,
  broken: 0,
  missed: 0,
  unseen: 0,
};
const times = judged.map((each) => each.millis).sort((a, b) => a - b);
const at = (share: number) =>
  times[Math.min(times.length - 1, Math.floor(share * times.length))] ?? 0;
const failed = models.filter((each) => "failed" in each && each.failed !== undefined);

const lines: Array<string> = [
  `Seeds ${first} to ${last}: ${judged.length} models judged, ${failed.length} the verifier could not finish`,
  ...table(
    "By what the rule says",
    tally((_, rule) => [rule.shape]),
  ),
  ...table(
    "By what the model is made of",
    tally((model) => model.features),
  ),
  ...table(
    "",
    tally(() => ["every rule"]),
  ),
  "",
  `Coverage: ${percent(all).trim()} of the rules that look true are proved (${all.proved} of ${all.proved + all.open})`,
  `Wrong proofs: ${all.wrong}`,
  `Time to verify a model: median ${(at(0.5) / 1000).toFixed(1)}s, nine in ten under ${(at(0.9) / 1000).toFixed(1)}s, longest ${((times.at(-1) ?? 0) / 1000).toFixed(1)}s`,
];
// What stands between the open rules and a proof, most common first.
const whys = new Map<string, number>();
for (const model of judged)
  for (const rule of model.rules)
    if (verdict(rule) === "open") {
      const why = `${rule.shape} | ${rule.why ?? "no reason given"}`;
      whys.set(why, (whys.get(why) ?? 0) + 1);
    }
lines.push("", "Why the open rules are not proved:");
for (const [why, count] of [...whys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20))
  lines.push(`${String(count).padStart(5)}  ${why.slice(0, 200)}`);
for (const model of judged)
  for (const rule of model.rules)
    if (verdict(rule) === "wrong")
      lines.push(`  WRONG ${model.model}.${rule.name}: ${rule.run!.join(", ")}`);
for (const model of judged)
  for (const text of model.disagreements ?? [])
    lines.push(`  DISAGREES ${model.model}: ${text.slice(0, 300)}`);
for (const each of failed)
  lines.push(`  could not finish G${each.seed}: ${String(each.failed).slice(0, 300)}`);

if (baseline) {
  const was = new Map<string, Verdict>();
  for (const model of baseline.models)
    if ("rules" in model)
      for (const rule of model.rules) was.set(`${model.model}.${rule.name}`, verdict(rule));
  const changed: Array<string> = [];
  for (const model of judged)
    for (const rule of model.rules) {
      const before = was.get(`${model.model}.${rule.name}`);
      if (before !== undefined && before !== verdict(rule))
        changed.push(`  ${model.model}.${rule.name}: ${before} -> ${verdict(rule)}`);
    }
  lines.push("", `Against the baseline: ${changed.length} rules stand otherwise`, ...changed);
}

console.log(lines.join("\n"));
writeFileSync(resolve(here, "latest.json"), `${JSON.stringify({ models }, null, 2)}\n`);
if (keep) {
  writeFileSync(baselineFile, `${JSON.stringify({ models }, null, 2)}\n`);
  console.log(`\nKept as ${baselineFile}`);
}
process.exit(
  all.wrong > 0 || judged.some((model) => (model.disagreements ?? []).length > 0) ? 1 : 0,
);
