// Measures the verifier on the models in `test/fixtures` and on the example
// bank, and holds each number against the last one kept.
//
//   pnpm bench                    measure, and print against bench/baseline.json
//   pnpm bench --keep             measure, and keep the result as the baseline
//   pnpm bench Bank Shop          only these models
//   BENCH_SECONDS=120 pnpm bench  how long one search may take (default 60)
//
// Two things are measured of each model:
//
// - Proofs: how each rule stands before any search. `proved` is for every
//   state and input, `checked` only as far as a search goes.
// - Search: every sequence of 1, 2, 3... commands, with delivery going wrong,
//   until one takes longer than the limit. `reach` is the most commands every
//   sequence was run for in that time.
//
// Counts are the same on every machine. Times are this machine's, so compare
// them only with a baseline taken on it.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = resolve(here, "../test/fixtures");
const bank = resolve(here, "../../../examples/cloudflare-domain/packages/domain/src");

interface Case {
  readonly model: string;
  readonly file: string;
  /** The files that declare its Apis, where they are not in the model's own. */
  readonly apis?: ReadonlyArray<string>;
}

const fixture = (model: string, file: string): Case => ({
  model,
  file: resolve(fixtures, `${file}.model.ts`),
});

const cases: ReadonlyArray<Case> = [
  fixture("Ladder", "Ladder"),
  fixture("Tally", "Tally"),
  fixture("Tickets", "Ticket"),
  fixture("Booth", "Booth"),
  fixture("Booking", "Booking"),
  fixture("Chores", "Chore"),
  fixture("Club", "Club"),
  fixture("Kiosk", "Kiosk"),
  fixture("Mall", "Mall"),
  fixture("Roster", "Roster"),
  fixture("Safe", "Safe"),
  fixture("Shop", "Shop"),
  fixture("Tills", "Till"),
  {
    model: "Bank",
    file: resolve(bank, "Bank.model.ts"),
    apis: [resolve(bank, "CustomerApi.api.ts"), resolve(bank, "SupportApi.api.ts")],
  },
];

interface Solver {
  readonly asked: number;
  readonly remembered: number;
  readonly millis: number;
}

interface Proofs {
  readonly millis: number;
  readonly rules: number;
  readonly standing: Readonly<Record<string, number>>;
  readonly unproved: ReadonlyArray<string>;
  readonly solver: Solver;
}

interface Search {
  readonly depth: number;
  readonly millis: number;
  /** The time the process worked: `undefined` in a baseline kept before it was measured. */
  readonly cpu?: number;
  readonly sequences: number;
  readonly states: number;
  readonly complete: number;
  /** The search ran out of new models: it ran the sequences of any length. */
  readonly exhausted?: boolean;
  readonly truncated: boolean;
  readonly broken: ReadonlyArray<{ readonly name: string; readonly steps: number }>;
  readonly unread: number;
  readonly undecided: number;
  readonly disagreements: number;
  readonly solver: Solver;
  readonly megabytes: number;
}

interface Measured {
  readonly model: string;
  readonly proofs: Proofs | { readonly failed: string };
  readonly searches: ReadonlyArray<Search>;
  /**
   * The most commands every sequence was run for inside the limit. A search
   * that ran dry has run every sequence there is, so it reaches as far as is asked.
   */
  readonly reach: number;
  /** A search ran out of new models: what it checked holds of the sequences of any length. */
  readonly exhausted?: boolean;
  /** The rules a search broke, each with the fewest commands a search that broke it ran to. */
  readonly breaks: ReadonlyArray<{ readonly name: string; readonly depth: number }>;
  /** Why the search stopped where it did. */
  readonly stopped: string;
}

interface Results {
  readonly seconds: number;
  readonly depths: number;
  readonly models: ReadonlyArray<Measured>;
}

const seconds = Number(process.env.BENCH_SECONDS ?? 60);
const depths = Number(process.env.BENCH_DEPTHS ?? 10);

/** One measurement in a process of its own, stopped at the limit. */
const one = (each: Case, depth: number, limit: number): Promise<object | string> =>
  new Promise((done) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        "--max-old-space-size=8192",
        resolve(here, "one.ts"),
        each.file,
        each.model,
        String(depth),
        "on",
        ...(each.apis ?? []),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), limit * 1000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal === "SIGKILL") return done(`over ${limit}s`);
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

const measure = async (each: Case): Promise<Measured> => {
  const proofs = await one(each, 0, seconds * 5);
  const searches: Array<Search> = [];
  let stopped = `every depth to ${depths}`;
  let dry = false;
  for (let depth = 1; depth <= depths; depth++) {
    const found = await one(each, depth, seconds);
    if (typeof found === "string") {
      stopped = `${depth} commands: ${found}`;
      break;
    }
    const search = { depth, ...(found as Omit<Search, "depth">) };
    searches.push(search);
    if (search.exhausted) {
      stopped = `no new model after ${depth} commands`;
      dry = true;
      break;
    }
    // A search that ran no more sequences than the one before has run them all.
    const before = searches.at(-2);
    if (before && before.sequences === search.sequences) {
      searches.pop();
      stopped = `nothing more after ${before.depth} commands`;
      dry = true;
      break;
    }
  }
  return {
    model: each.model,
    proofs: typeof proofs === "string" ? { failed: proofs } : (proofs as Proofs),
    searches,
    reach: dry ? depths : (searches.at(-1)?.depth ?? 0),
    exhausted: dry,
    breaks: [...new Set(searches.flatMap((search) => search.broken.map((rule) => rule.name)))].map(
      (name) => ({
        name,
        depth: searches.find((search) => search.broken.some((rule) => rule.name === name))!.depth,
      }),
    ),
    stopped,
  };
};

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const only = args.filter((arg) => !arg.startsWith("--"));
const chosen = cases.filter((each) => only.length === 0 || only.includes(each.model));

const baselineFile = resolve(here, "baseline.json");
const read = (file: string): Results | undefined => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};
const baseline = read(baselineFile);

const models: Array<Measured> = [];
for (const each of chosen) {
  process.stderr.write(`${each.model}...`);
  const measured = await measure(each);
  models.push(measured);
  process.stderr.write(` reach ${measured.reach} (${measured.stopped})\n`);
}
const results: Results = { seconds, depths, models };

const cell = (text: string | number, width: number) => String(text).padStart(width);
const change = (now: number, then: number | undefined, lowerIsBetter: boolean): string => {
  if (then === undefined || then === now) return "";
  const better = lowerIsBetter ? now < then : now > then;
  const ratio = then === 0 ? "" : ` ${(now / then).toFixed(2)}x`;
  return ` (${better ? "better" : "worse"}: was ${then}${ratio})`;
};

const lines: Array<string> = [];
const provedOf = (proofs: Measured["proofs"]) =>
  "failed" in proofs ? 0 : (proofs.standing.proved ?? 0);
const rulesOf = (proofs: Measured["proofs"]) => ("failed" in proofs ? 0 : proofs.rules);

lines.push(`Limit: ${seconds}s a search, to ${depths} commands`, "");
lines.push(
  `${"model".padEnd(10)}${cell("proved", 8)}${cell("reach", 7)}${cell("breaks", 8)}  ${"deepest search".padEnd(46)}  stopped`,
);
for (const now of models) {
  const then = baseline?.models.find((each) => each.model === now.model);
  const last = now.searches.at(-1);
  const deepest = last
    ? `${last.sequences} sequences, ${(last.millis / 1000).toFixed(1)}s, solver ${Math.round((100 * last.solver.millis) / Math.max(1, last.millis))}%`
    : "none";
  lines.push(
    `${now.model.padEnd(10)}${cell(`${provedOf(now.proofs)}/${rulesOf(now.proofs)}`, 8)}${cell(now.reach, 7)}${cell(now.breaks.length, 8)}  ${deepest.padEnd(46)}  ${now.stopped}` +
      change(provedOf(now.proofs), then && provedOf(then.proofs), false).replace("(", "(proved ") +
      change(now.reach, then?.reach, false).replace("(", "(reach "),
  );
}

// With workers the time worked is spread over processes this one does not count.
const workers = Number(process.env.BENCH_WORKERS ?? 0) > 1;
// The same search, now and then: the time is what changed.
lines.push("", "Time of each search both runs made, in seconds:");
let nowTotal = 0;
let thenTotal = 0;
for (const now of models) {
  const then = baseline?.models.find((each) => each.model === now.model);
  const row = now.searches.map((search) => {
    const before = then?.searches.find((each) => each.depth === search.depth);
    // The time worked, where both runs measured it: a busy machine stretches the clock.
    if (before) {
      const worked = search.cpu !== undefined && before.cpu !== undefined && !workers;
      nowTotal += worked ? search.cpu! : search.millis;
      thenTotal += worked ? before.cpu! : before.millis;
    }
    const was = before ? `/${(before.millis / 1000).toFixed(1)}` : "";
    return `${search.depth}: ${(search.millis / 1000).toFixed(1)}${was}`;
  });
  lines.push(`  ${now.model.padEnd(10)}${row.join("   ")}`);
}

const total = (of: (measured: Measured) => number, from: ReadonlyArray<Measured>) =>
  from.reduce((sum, each) => sum + of(each), 0);
lines.push("", "Score:");
lines.push(
  `  reach   ${total((each) => each.reach, models)}` +
    change(
      total((each) => each.reach, models),
      baseline &&
        total(
          (each) => each.reach,
          baseline.models.filter((each) => models.some((now) => now.model === each.model)),
        ),
      false,
    ),
);
lines.push(
  `  breaks  ${total((each) => each.breaks.length, models)} rules a search broke` +
    change(
      total((each) => each.breaks.length, models),
      baseline &&
        total(
          (each) => each.breaks?.length ?? 0,
          baseline.models.filter((each) => models.some((now) => now.model === each.model)),
        ),
      false,
    ),
);
// A rule a proof could be had of: not one a search broke, which is false, and not one that
// says something can happen, which a sequence that gets there answers.
const provableOf = (each: Measured): number =>
  "failed" in each.proofs
    ? 0
    : each.proofs.rules -
      (each.proofs.standing.reached ?? 0) -
      (each.proofs.standing.unreached ?? 0) -
      (each.breaks?.length ?? 0);
const unprovedOf = (each: Measured): ReadonlyArray<string> =>
  "failed" in each.proofs
    ? []
    : each.proofs.unproved.filter(
        (name) => !each.breaks?.some((broken) => name.endsWith(`.${broken.name}`)),
      );
lines.push(
  `  proved  ${total((each) => provedOf(each.proofs), models)} of the ${total(provableOf, models)} rules a proof could be had of (${total((each) => rulesOf(each.proofs), models)} rules in all: ${total((each) => each.breaks?.length ?? 0, models)} are false and a search breaks them, and ${total((each) => ("failed" in each.proofs ? 0 : (each.proofs.standing.reached ?? 0) + (each.proofs.standing.unreached ?? 0)), models)} say something can happen)` +
    change(
      total((each) => provedOf(each.proofs), models),
      baseline &&
        total(
          (each) => provedOf(each.proofs),
          baseline.models.filter((each) => models.some((now) => now.model === each.model)),
        ),
      false,
    ),
);
// A rule holds of every sequence when it is proved, or when a search that ran them all kept it.
const settledOf = (each: Measured): number =>
  "failed" in each.proofs
    ? 0
    : provedOf(each.proofs) +
      (each.exhausted
        ? each.proofs.unproved.filter(
            (name) => !each.breaks?.some((broken) => name.endsWith(`.${broken.name}`)),
          ).length
        : 0);
lines.push(
  `  settled ${total(settledOf, models)} of ${total((each) => rulesOf(each.proofs), models)} rules hold of the sequences of any length: proved, or kept by a search that ran them all` +
    change(
      total(settledOf, models),
      baseline &&
        total(
          settledOf,
          baseline.models.filter((each) => models.some((now) => now.model === each.model)),
        ),
      false,
    ),
);
// The rules a search stands in for a proof of, and has not run every sequence for:
// what a proof over the whole model has to close.
const open = models.flatMap((each) =>
  "failed" in each.proofs || each.exhausted
    ? []
    : each.proofs.unproved.filter(
        (name) => !each.breaks?.some((broken) => name.endsWith(`.${broken.name}`)),
      ),
);
lines.push(
  `  open    ${open.length} rules checked only to a depth${open.length > 0 ? `: ${open.join(", ")}` : ""}`,
);
const unproved = models.flatMap(unprovedOf);
if (unproved.length > 0) lines.push(`  not proved: ${unproved.join(", ")}`);
if (thenTotal > 0)
  lines.push(
    `  time    ${(nowTotal / 1000).toFixed(1)}s for the searches both runs made, was ${(thenTotal / 1000).toFixed(1)}s (${(thenTotal / nowTotal).toFixed(2)}x faster)`,
  );

console.log(lines.join("\n"));
writeFileSync(resolve(here, "latest.json"), `${JSON.stringify(results, null, 2)}\n`);
if (keep) {
  // Kept whole only when every model was measured: a part would lose the others.
  const merged: Results =
    only.length === 0 || !baseline
      ? results
      : {
          ...results,
          models: cases.flatMap((each) => {
            const found =
              models.find((now) => now.model === each.model) ??
              baseline.models.find((then) => then.model === each.model);
            return found ? [found] : [];
          }),
        };
  writeFileSync(baselineFile, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`\nKept as ${baselineFile}`);
}
