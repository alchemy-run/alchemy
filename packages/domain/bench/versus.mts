// Holds this checkout's verifier against another commit's, on the same models, on this machine.
//
//   node bench/versus.mts                 against origin/main: the fixtures, and seeds 1 to 40
//   node bench/versus.mts origin/main 1 8 against a commit, on some seeds
//   VERSUS_SECONDS=300                    how long one file may take (default 300)
//   VERSUS_FIXTURES=0                     leave the fixtures out
//   VERSUS_ONLY=theirs                    run only the other commit's, and keep what it finds
//   VERSUS_AGAINST=ours                   hold the other commit's standings to this checkout's
//                                         as it runs by default, not with whole numbers exact:
//                                         for another commit that runs the native engine too
//
// What the other commit finds of a file is kept in `.cache/versus/`, by the commit: it is
// the slow one, and it does not change. A later run reads it and runs only this checkout's.
//
// Both are asked the one line a test writes, of every model a file declares:
//
//   Verify.report(Model, { apis })
//
// The models are the ones `bench/corpus/gen.ts` writes from a seed, which nobody tuned
// either verifier to, and the fixtures in `test/fixtures`, which the engine here was
// written beside. The two are counted apart.
//
// The other commit's `packages/domain` is written out in a temporary directory with this
// checkout's installed dependencies, and the models are copied beside each, so nothing is
// checked out. Each file is verified in a process of its own, with no answers kept from an
// earlier run. Its time is the processor's, with every process it starts, and not the
// clock's: a busy machine stretches the clock.
//
// A rule one verifier proves and the other breaks is a wrong proof of one of them, and so
// is a rule proved that the corpus's baseline saw a real run break. Either fails this.
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "./corpus/gen.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ours = resolve(here, "..");
const root = resolve(ours, "..", "..");
const args = process.argv.slice(2);
const commit = args.find((arg) => Number.isNaN(Number(arg))) ?? "origin/main";
const [first = 1, last = 40] = args.filter((arg) => !Number.isNaN(Number(arg))).map(Number);
const seconds = Number(process.env.VERSUS_SECONDS ?? 300);

/** Verifies every model a file declares that an Api serves: the same file in each tree. */
const ONE = `
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
const [file, more] = process.argv.slice(2);
const module = await import(file);
const found = {};
for (const [name, model] of Object.entries(module)) {
  if (typeof model !== "function" || typeof model.modelName !== "string") continue;
  const apis = Object.values(module).filter((value) => typeof value === "function" && value.model === model);
  if (apis.length === 0) continue;
  const options = JSON.parse(more ?? "{}");
  // The engine here is told which external systems answer and who calls: the file's own.
  // The other commit's verifier takes neither option, and finds them by itself.
  if (options.declared) {
    delete options.declared;
    const of = (kind) => Object.values(module).filter((value) => typeof value === "function" && value.kind === kind);
    if (of("ExternalSystem").length > 0) options.externals = of("ExternalSystem");
    if (of("RequestContext").length > 0) options.contexts = of("RequestContext");
  }
  found[name] = await Effect.runPromise(
    Verify.report(model, { source: file, apis, ...options }).pipe(
      Effect.map((report) => report.rules.map((rule) => [rule.name.split(".").slice(-2).join("."), rule.standing])),
      Effect.catch((error) => Effect.succeed(String(error.message ?? error).split("\\n")[0].slice(0, 160))),
      Effect.provide(NodeServices.layer),
    ),
  );
}
console.log("\\n" + JSON.stringify(found));
process.exit(0);
`;

/** Every package one directory of `node_modules` has, linked into another. */
const link = (from: string, to: string) => {
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      mkdirSync(join(to, name), { recursive: true });
      for (const inner of readdirSync(join(from, name)))
        if (!existsSync(join(to, name, inner)))
          symlinkSync(realpathSync(join(from, name, inner)), join(to, name, inner));
    } else if (!existsSync(join(to, name)))
      symlinkSync(realpathSync(join(from, name)), join(to, name));
  }
};

// The other commit's package, with what this checkout has installed.
const work = mkdtempSync(join(tmpdir(), "domain-versus-"));
execFileSync("sh", [
  "-c",
  `git -C "${root}" archive "${commit}" packages/domain | tar -x -C "${work}"`,
]);
const theirs = join(work, "packages", "domain");
mkdirSync(join(theirs, "node_modules"), { recursive: true });
link(join(ours, "node_modules"), join(theirs, "node_modules"));
// What it depended on before the prover was a package of its own.
link(join(root, "packages", "symbolic", "node_modules"), join(theirs, "node_modules"));

// The models, the same in each tree: a model resolves `@alchemy.run/domain` to the package it is in.
// They are kept out of what is type-checked and formatted, in a directory git ignores, and
// out of `node_modules`, where Node does not read TypeScript.
const models = (tree: string) => join(tree, ".cache", "versus");
const files: Array<{ readonly set: "fixtures" | "generated"; readonly name: string }> = [];
for (const tree of [ours, theirs]) {
  mkdirSync(models(tree), { recursive: true });
  if (process.env.VERSUS_FIXTURES !== "0")
    cpSync(join(ours, "test", "fixtures"), join(models(tree), "fixtures"), {
      recursive: true,
      filter: (path) => !path.endsWith(".json"),
    });
  mkdirSync(join(models(tree), "generated"), { recursive: true });
  for (let seed = first; seed <= last; seed++) {
    const { source, meta } = generate(seed);
    writeFileSync(join(models(tree), "generated", `${meta.model}.model.ts`), source);
  }
}
if (process.env.VERSUS_FIXTURES !== "0")
  for (const name of readdirSync(join(models(ours), "fixtures")).sort())
    if (name.endsWith(".model.ts")) files.push({ set: "fixtures", name });
for (let seed = first; seed <= last; seed++)
  files.push({ set: "generated", name: `${generate(seed).meta.model}.model.ts` });

type Rules = ReadonlyArray<readonly [string, string]>;
interface Ran {
  /** Each model of the file: its rules, or why it was not verified. */
  readonly found: Readonly<Record<string, Rules | string>>;
  readonly cpu: number;
  /** The clock's time: what whoever runs it waits. */
  readonly wall?: number;
  readonly failed?: string;
}

/** One file verified, in a process of its own: what was found, and the processor's time it took. */
const run = (tree: string, file: string, more: object): Promise<Ran> =>
  new Promise((done) => {
    const script = join(models(tree), "one.mts");
    writeFileSync(script, ONE);
    const node = `"${process.execPath}" --experimental-transform-types --disable-warning=ExperimentalWarning "${script}" "${file}" '${JSON.stringify(more)}'`;
    // The shell's `time` counts the processes a verification starts: the engine, and a solver.
    const child = spawn("bash", ["-c", `time -p ${node}`], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
    child.on("close", (_, signal) => {
      clearTimeout(timer);
      const took = (word: string) =>
        Number(new RegExp(`^${word} ([0-9.]+)$`, "m").exec(err)?.[1] ?? 0);
      const cpu = took("user") + took("sys");
      const wall = took("real");
      if (signal === "SIGKILL")
        return done({ found: {}, cpu: seconds, wall: seconds, failed: `over ${seconds}s` });
      const line = out.trim().split("\n").at(-1) ?? "";
      if (!line.startsWith("{"))
        return done({
          found: {},
          cpu,
          wall,
          failed: (
            err.split("\n").find((text) => /Error|error/.test(text)) ?? "it gave no report"
          ).slice(0, 160),
        });
      done({ found: JSON.parse(line), cpu, wall });
    });
  });

const baseline = JSON.parse(readFileSync(join(here, "corpus", "baseline.json"), "utf8")) as {
  readonly models: ReadonlyArray<{
    readonly model: string;
    readonly rules: ReadonlyArray<{ readonly name: string; readonly run?: ReadonlyArray<string> }>;
  }>;
};

const sides = ["theirs", "ours", "exact"] as const;
type Side = (typeof sides)[number];
const sets = ["fixtures", "generated"] as const;
const blank = () => ({ fixtures: {}, generated: {} }) as Record<string, Record<string, number>>;
const tally: Record<Side, Record<string, Record<string, number>>> = {
  theirs: blank(),
  ours: blank(),
  exact: blank(),
};
const times: Record<Side, Record<string, Array<number>>> = {
  theirs: { fixtures: [], generated: [] },
  ours: { fixtures: [], generated: [] },
  exact: { fixtures: [], generated: [] },
};
const walls: Record<Side, Record<string, Array<number>>> = {
  theirs: { fixtures: [], generated: [] },
  ours: { fixtures: [], generated: [] },
  exact: { fixtures: [], generated: [] },
};
const wrong: Array<string> = [];
/** What the other commit settled and this one does not, with whole numbers taken as it takes them. */
const lost: Array<string> = [];
const unverified: Array<string> = [];
const rows: Array<string> = [];

const sha = execFileSync("git", ["-C", root, "rev-parse", "--short", commit]).toString().trim();
const keptFile = join(models(ours), `theirs-${sha}-${seconds}s.json`);
const kept: Record<string, Ran> = existsSync(keptFile)
  ? JSON.parse(readFileSync(keptFile, "utf8"))
  : {};
const none: Ran = { found: {}, cpu: 0 };
const only = process.env.VERSUS_ONLY;

for (const { set, name } of files) {
  const at = (tree: string) => join(models(tree), set, name);
  const key = `${set}/${name}`;
  if (kept[key] === undefined && only !== "ours") {
    kept[key] = await run(theirs, at(theirs), {});
    writeFileSync(keptFile, `${JSON.stringify(kept, null, 1)}\n`);
  }
  const ran: Record<Side, Ran> = {
    theirs: kept[key] ?? none,
    ours: only === "theirs" ? none : await run(ours, at(ours), { cache: false, declared: true }),
    // As the other commit takes them: whole numbers exact, whatever a command is given.
    exact:
      only === "theirs"
        ? none
        : await run(ours, at(ours), { cache: false, declared: true, exact: true }),
  };
  const real = new Set(
    baseline.models
      .find((each) => `${each.model}.model.ts` === name)
      ?.rules.filter((rule) => rule.run !== undefined)
      .map((rule) => rule.name) ?? [],
  );
  const short = (rule: string) => rule.split(".").at(-1)!;
  const proved: Record<Side, number> = { theirs: 0, ours: 0, exact: 0 };
  let rules = 0;
  for (const side of sides) {
    times[side][set]!.push(ran[side].cpu);
    // The other commit's verifier runs on one thread: its processor's time is its clock's.
    walls[side][set]!.push(ran[side].wall ?? ran[side].cpu);
    const count = (key: string) => (tally[side][set]![key] = (tally[side][set]![key] ?? 0) + 1);
    if (ran[side].failed !== undefined) {
      count("files not verified");
      unverified.push(`${side}: ${name}: ${ran[side].failed}`);
    }
    for (const [model, found] of Object.entries(ran[side].found)) {
      if (typeof found === "string") {
        count("models not verified");
        unverified.push(`${side}: ${name} ${model}: ${found}`);
        continue;
      }
      if (side === "ours") rules += found.length;
      for (const [rule, standing] of found) {
        count(standing);
        if (standing === "proved") proved[side]++;
        if (standing === "proved" && real.has(short(rule)))
          wrong.push(`${side}: ${name} ${rule} is proved, and a real run breaks it`);
        if (standing !== "broken" && real.has(short(rule))) count("false, and not found");
      }
    }
  }
  for (const [model, found] of Object.entries(ran.theirs.found)) {
    if (typeof found === "string") continue;
    const mine = ran[process.env.VERSUS_AGAINST === "ours" ? "ours" : "exact"].found[model];
    const now = new Map(typeof mine === "string" || mine === undefined ? [] : mine);
    for (const [rule, standing] of found) {
      const stands = now.get(rule);
      if (
        (standing === "proved" && stands === "broken") ||
        (standing === "broken" && stands === "proved")
      )
        wrong.push(
          `${name} ${model} ${rule}: ${standing} there, ${stands} here: one of them is wrong`,
        );
      else if ((standing === "proved" || standing === "broken") && stands !== standing)
        lost.push(`${name} ${model} ${rule}: ${standing} there, ${stands ?? "not reported"} here`);
    }
  }
  const row = `| ${name.replace(".model.ts", "")} | ${rules} | ${proved.theirs} | ${proved.ours} | ${proved.exact} | ${ran.theirs.cpu.toFixed(1)}s | ${(ran.ours.wall ?? ran.ours.cpu).toFixed(1)}s | ${ran.ours.cpu.toFixed(1)}s |`;
  rows.push(row);
  process.stderr.write(`${row}\n`);
}

const median = (all: ReadonlyArray<number>) =>
  [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
const result = {
  commit: sha,
  head: execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"]).toString().trim(),
  seeds: [first, last],
  tally,
  cpu: Object.fromEntries(
    sides.map((side) => [
      side,
      Object.fromEntries(
        sets.map((set) => [
          set,
          {
            files: times[side][set]!.length,
            median: median(times[side][set]!),
            longest: Math.max(0, ...times[side][set]!),
            total: times[side][set]!.reduce((total, each) => total + each, 0),
            wall: {
              median: median(walls[side][set]!),
              longest: Math.max(0, ...walls[side][set]!),
              total: walls[side][set]!.reduce((total, each) => total + each, 0),
            },
          },
        ]),
      ),
    ]),
  ),
  wrong,
  lost,
  unverified,
};
writeFileSync(join(here, "versus.json"), `${JSON.stringify(result, null, 2)}\n`);
console.log(
  `| Model file | Rules | Proved at ${result.commit} | Proved here | Proved here, numbers taken as exact | Time at ${result.commit} | Time here | Processor time here |`,
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const row of rows) console.log(row);
console.log(JSON.stringify(result, null, 2));
process.exit(wrong.length > 0 ? 1 : 0);
