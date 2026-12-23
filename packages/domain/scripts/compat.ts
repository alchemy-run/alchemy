/**
 * How much of `effect` the engine runs, and what to teach it next.
 *
 * Every function each module of the installed `effect` exports is put in one of four:
 *
 * - `runs`: the engine's support table (`symbolic --support`) says it runs it. A row of
 *   that table has a case held to real JavaScript (`test/NativeSupport.test.ts`), so a
 *   function counts only once it is tested.
 * - `judged`: it is not a handler's to call, and says why (`@alchemy.run/symbolic`'s
 *   `Judged.ts`: a promise, a fiber, the machine's clock). These are left out of the count.
 * - `opaque`: its module is run whole without being looked inside (`Schema.*`, `Layer.*`).
 * - `missing`: the rest. This is the work.
 *
 * Nothing here is guessed or sampled: the same `effect`, engine and tables give the same
 * report. Run it, teach the engine the first module of `next`, run it again.
 *
 * ```sh
 * pnpm --filter @alchemy.run/domain compat            # the table, and what is next
 * pnpm --filter @alchemy.run/domain compat Match      # every function of one module
 * pnpm --filter @alchemy.run/domain compat --json     # the whole report, for a tool
 * pnpm --filter @alchemy.run/domain compat --check    # fails where less runs than was written down
 * pnpm --filter @alchemy.run/domain compat --write    # writes down what runs now
 * ```
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { JUDGED } from "../../symbolic/src/Judged.ts";
import { binary } from "../src/Native.ts";
import { BESIDE, BESIDE_MODULES } from "./judged.ts";

/**
 * The modules, in the order they are taught. A tier is how much a `decide`, an `evolve` or
 * a rule leans on it: what a pure handler is written with comes first, what an effectful one
 * yields second, and what runs beside a handler last.
 */
const TIERS: ReadonlyArray<ReadonlyArray<string>> = [
  "Match Option Result Array Record Struct Predicate Boolean Number String Order Ordering Equal Equivalence Tuple Function Optic UndefinedOr Reducer Combiner Data Brand",
  "Effect Exit Cause Duration DateTime BigDecimal BigInt Rational HashMap HashSet Chunk Iterable Redacted Filter Schema Context",
  "Stream Sink Channel Ref SynchronizedRef SubscriptionRef Queue PubSub Deferred Fiber Schedule Scope Layer Cache Random Clock MutableHashMap MutableHashSet MutableRef MutableList Trie Graph",
].map((tier) => tier.split(" "));

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const effectHome = path.dirname(require.resolve("effect/package.json"));
const effectVersion = (
  JSON.parse(fs.readFileSync(path.join(effectHome, "package.json"), "utf8")) as { version: string }
).version;

interface Row {
  readonly kind: string;
  readonly name: string;
  readonly runs: boolean;
}

const program = binary(process.env.SYMBOLIC_BINARY);
if (program === undefined || !fs.existsSync(program)) {
  console.error("the engine is not built: run `cargo build --release` in crates/");
  process.exit(2);
}
const table: ReadonlyArray<Row> = JSON.parse(
  execFileSync(program, ["--support"], { encoding: "utf8" }),
);
const library = table.filter((row) => row.kind === "library");
const runs = new Set(library.filter((row) => row.runs).map((row) => row.name));
const refused = new Set(library.filter((row) => !row.runs).map((row) => row.name));

/** How many lines of the old prover's conformance table call a function: tests ready to port. */
const conformance = fs.readFileSync(
  path.join(here, "../../symbolic/test/conformance/cases.ts"),
  "utf8",
);
const linesFor = (module: string, name: string): number =>
  conformance.split(`${module === "BigInt" ? "BigInts" : module}.${name}(`).length - 1;

type Standing = "runs" | "refused" | "judged" | "opaque" | "missing";

interface Entry {
  readonly name: string;
  readonly standing: Standing;
  /** Why it is judged out, where it is. */
  readonly why?: string;
  /** Lines of the old conformance table that call it. */
  readonly lines: number;
}

interface Module {
  readonly module: string;
  readonly tier: number;
  readonly entries: ReadonlyArray<Entry>;
  readonly runs: number;
  readonly missing: number;
  /** Of what a handler can call: `runs / (runs + missing)`. */
  readonly percent: number;
}

/** What a module exports that code can call or read: its functions and its values. */
const exportsOf = async (module: string): Promise<ReadonlyArray<string>> => {
  const loaded = (await import(`effect/${module}`)) as Record<string, unknown>;
  return Object.keys(loaded)
    .filter((name) => /^[A-Za-z]/.test(name) && !name.endsWith("TypeId"))
    .sort();
};

const report = async (): Promise<ReadonlyArray<Module>> => {
  const out: Array<Module> = [];
  for (const [tier, modules] of TIERS.entries()) {
    for (const module of modules) {
      const opaque = runs.has(`${module}.*`);
      const entries: Array<Entry> = (await exportsOf(module)).map((name) => {
        const id = `${module}.${name}`;
        const why =
          JUDGED.get(`effect/${module}:${name}`) ??
          BESIDE.get(`effect/${module}:${name}`) ??
          (runs.has(id) ? undefined : BESIDE_MODULES.get(module));
        const standing: Standing = runs.has(id)
          ? "runs"
          : refused.has(id)
            ? "refused"
            : why !== undefined
              ? "judged"
              : opaque
                ? "opaque"
                : "missing";
        return {
          name,
          standing,
          ...(why === undefined ? {} : { why }),
          lines: linesFor(module, name),
        };
      });
      const count = (standing: Standing) =>
        entries.filter((entry) => entry.standing === standing).length;
      const ran = count("runs");
      const missing = count("missing") + count("opaque") + count("refused");
      out.push({
        module,
        tier: tier + 1,
        entries,
        runs: ran,
        missing,
        percent: ran + missing === 0 ? 100 : Math.round((ran / (ran + missing)) * 1000) / 10,
      });
    }
  }
  return out;
};

const baselinePath = path.join(here, "compat.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const named = args.filter((arg) => !arg.startsWith("--"));
const modules = await report();

const total = (of: ReadonlyArray<Module>) => {
  const ran = of.reduce((sum, module) => sum + module.runs, 0);
  const missing = of.reduce((sum, module) => sum + module.missing, 0);
  return { runs: ran, missing, percent: Math.round((ran / (ran + missing)) * 1000) / 10 };
};

/** What runs, by module: what `--write` keeps and `--check` holds the engine to. */
const standing = Object.fromEntries(
  modules.map((module) => [
    module.module,
    module.entries.filter((entry) => entry.standing === "runs").map((entry) => entry.name),
  ]),
);

if (flags.has("--json")) {
  console.log(JSON.stringify({ effect: effectVersion, total: total(modules), modules }, null, 2));
} else if (flags.has("--write")) {
  fs.writeFileSync(
    baselinePath,
    `${JSON.stringify({ effect: effectVersion, total: total(modules), runs: standing }, null, 2)}\n`,
  );
  console.log(`wrote ${path.relative(process.cwd(), baselinePath)}`);
} else if (flags.has("--check")) {
  const kept = JSON.parse(fs.readFileSync(baselinePath, "utf8")) as {
    readonly runs: Readonly<Record<string, ReadonlyArray<string>>>;
  };
  const lost = Object.entries(kept.runs).flatMap(([module, names]) =>
    names
      .filter((name) => !(standing[module] ?? []).includes(name))
      .map((name) => `${module}.${name}`),
  );
  const gained = Object.entries(standing).flatMap(([module, names]) =>
    names
      .filter((name) => !(kept.runs[module] ?? []).includes(name))
      .map((name) => `${module}.${name}`),
  );
  if (lost.length > 0) console.error(`no longer run: ${lost.join(", ")}`);
  if (gained.length > 0)
    console.error(`run and not written down (\`compat --write\`): ${gained.join(", ")}`);
  process.exit(lost.length > 0 || gained.length > 0 ? 1 : 0);
} else if (named.length > 0) {
  for (const name of named) {
    const module = modules.find((one) => one.module === name);
    if (module === undefined) {
      console.error(
        `${name} is no module this reads: ${modules.map((one) => one.module).join(", ")}`,
      );
      process.exit(2);
    }
    console.log(
      `${module.module}: ${module.runs} of ${module.runs + module.missing} run (${module.percent}%)`,
    );
    for (const kind of ["missing", "opaque", "runs", "refused", "judged"] as const) {
      const of = module.entries.filter((entry) => entry.standing === kind);
      if (of.length === 0) continue;
      console.log(`\n${kind} (${of.length})`);
      for (const entry of of)
        console.log(
          `  ${entry.name}${entry.lines > 0 ? `  [${entry.lines} conformance lines]` : ""}${entry.why === undefined ? "" : `  — ${entry.why}`}`,
        );
    }
  }
} else {
  const pad = (text: string | number, width: number) => String(text).padEnd(width);
  console.log(`effect ${effectVersion}\n`);
  console.log(`${pad("tier", 5)}${pad("module", 18)}${pad("runs", 7)}${pad("missing", 9)}%`);
  for (const module of modules)
    console.log(
      `${pad(module.tier, 5)}${pad(module.module, 18)}${pad(module.runs, 7)}${pad(module.missing, 9)}${module.percent}`,
    );
  for (const tier of [1, 2, 3]) {
    const of = total(modules.filter((module) => module.tier === tier));
    console.log(`\ntier ${tier}: ${of.runs} of ${of.runs + of.missing} run (${of.percent}%)`);
  }
  const all = total(modules);
  console.log(`\nall: ${all.runs} of ${all.runs + all.missing} run (${all.percent}%)`);
  // The first module with anything missing, in the order they are taught.
  const next = modules.find((module) => module.missing > 0);
  if (next !== undefined) {
    const missing = next.entries.filter(
      (entry) => entry.standing === "missing" || entry.standing === "opaque",
    );
    console.log(
      `\nnext: ${next.module} (${missing.length} missing)\n  ${missing.map((entry) => entry.name).join(", ")}`,
    );
  }
}
