// One measurement of one model, in a process of its own, so that its memory
// and its time are its own. Prints a line of JSON.
//
//   node one.ts <file> <model> <depth> <on|off> [api files...]
//
// A depth of 0 measures the proofs: how each rule stands with no search to
// speak of. Any other measures the search: every sequence of up to `depth`
// commands, with the faults on or off.
import * as Explore from "@alchemy.run/domain/Explore";
import * as Verify from "@alchemy.run/domain/Verify";
import * as Smt from "@alchemy.run/formal-effect/Smt";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const [file, name, depthText, faultsText] = process.argv.slice(2);
const depth = Number(depthText);
const faults = faultsText !== "off";

interface Named {
  readonly modelName?: string;
  readonly apiName?: string;
  readonly model?: unknown;
}

const exported: Record<string, Named> = await import(file!);
const values = Object.values(exported).filter(
  (value) => typeof value === "function" || (typeof value === "object" && value !== null),
);
const model = values.find((value) => value.modelName === name);
if (!model) throw new Error(`${file} exports no model named ${name}`);
// A model's Apis are declared beside it, or in files of their own.
const apis = [
  ...values,
  ...(await Promise.all(process.argv.slice(6).map((path) => import(path)))).flatMap(
    (module: Record<string, Named>) => Object.values(module),
  ),
].filter((value) => value?.apiName !== undefined && value.model === model);
if (apis.length === 0) throw new Error(`${file} exports no Api of ${name}`);

const meter = Smt.meter();
const layer = Layer.merge(NodeServices.layer, Layer.succeed(Smt.Metered, meter));
const began = performance.now();
// The time this process worked, in milliseconds: what a busy machine changes far less than
// the time that passed. It leaves out what workers did, so a run with them is told by the clock.
const cpu = (): number => {
  const used = process.cpuUsage();
  return Math.round((used.user + used.system) / 1000);
};

if (depth === 0) {
  const verified = await Effect.runPromise(
    Verify.report(model as never, {
      source: file!,
      apis: apis as never,
      depth: 1,
      walks: { count: 0 },
      faults: { redeliver: false, reorder: false, rerun: false },
    }).pipe(Effect.provide(layer)),
  );
  const standing: Record<string, number> = {};
  for (const rule of verified.rules) standing[rule.standing] = (standing[rule.standing] ?? 0) + 1;
  console.log(
    JSON.stringify({
      millis: Math.round(performance.now() - began),
      cpu: cpu(),
      rules: verified.rules.length,
      standing,
      // The rules a search has to stand in for a proof of, by name.
      unproved: verified.rules
        .filter((rule) => rule.standing === "checked" || rule.standing === "unseen")
        .map((rule) => rule.name),
      solver: {
        asked: meter.asked,
        remembered: meter.remembered,
        millis: Math.round(meter.millis),
      },
      megabytes: Math.round(process.resourceUsage().maxRSS / 1024),
    }),
  );
  process.exit(0);
}

const report = await Effect.runPromise(
  Explore.report(model as never, {
    source: file!,
    apis: apis as never,
    depth,
    budget: 10_000_000,
    faults: {
      redeliver: (process.env.F ?? "").includes("d"),
      reorder: (process.env.F ?? "").includes("o"),
      rerun: (process.env.F ?? "").includes("r"),
    },
    // `BENCH_WORKERS=8` runs the longest sequences in as many processes.
    ...(Number(process.env.BENCH_WORKERS ?? 0) > 1
      ? {
          workers: {
            count: Number(process.env.BENCH_WORKERS),
            apis: [file!, ...process.argv.slice(6)],
          },
        }
      : {}),
  }).pipe(Effect.provide(layer)),
);
const millis = performance.now() - began;

console.log(
  JSON.stringify({
    millis: Math.round(millis),
    cpu: cpu(),
    sequences: report.sequences,
    states: report.states,
    merged: report.merged,
    exhausted: report.exhausted,
    complete: report.complete,
    truncated: report.truncated,
    // What the search found: a rule broken, with how many steps the shortest story takes.
    broken: report.rules.flatMap((rule) =>
      rule.broken ? [{ name: rule.name, steps: rule.broken.length }] : [],
    ),
    unread: report.unread.length,
    undecided: report.undecided.reduce((total, each) => total + each.times, 0),
    disagreements: report.disagreements.length,
    solver: {
      asked: meter.asked,
      remembered: meter.remembered,
      millis: Math.round(meter.millis),
    },
    megabytes: Math.round(process.resourceUsage().maxRSS / 1024),
  }),
);
process.exit(0);
