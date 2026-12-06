import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Judges one generated model twice, in a process of its own, and prints a line of JSON.
//
//   node judge.ts <seed> [walks] [length]
//
// - The verifier says how each rule stands: proved, checked, broken.
// - The model is run for real, in memory: commands picked at random, and after
//   each one every rule is called as the JavaScript it is, on what the
//   instances hold. Nothing of the verifier is in that run, so a rule it
//   proved and a run breaks is a proof that is wrong.
import * as Explore from "@alchemy.run/domain/Explore";
import { loose, probe, Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { generate } from "./gen.ts";

const here = dirname(fileURLToPath(import.meta.url));
const seed = Number(process.argv[2]);
const walks = Number(process.argv[3] ?? 150);
const length = Number(process.argv[4] ?? 10);

const { source, meta } = generate(seed);
const file = resolve(here, "generated", `${meta.model}.model.ts`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, source);

const module: Record<string, any> = await import(file);
const model = module[meta.model];
const api = module[`${meta.model}Api`];

const random = (from: number) => {
  let state = from >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** The first run that broke each rule, as the commands sent. */
const violated = new Map<string, ReadonlyArray<string>>();
const failures: Array<string> = [];
const story = Story.make(model, module.Live ? { layer: module.Live } : ({} as never)) as (
  ...steps: ReadonlyArray<unknown>
) => Effect.Effect<void, Error>;

const simBegan = performance.now();
for (let walk = 0; walk < walks; walk++) {
  const next = random(seed * 7919 + walk);
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
  const sent: Array<string> = [];
  const steps: Array<unknown> = [loose];
  for (let at = 0; at < length; at++) {
    const command = pick(meta.commands);
    const input: Record<string, unknown> = {};
    for (const [field, kind] of Object.entries(command.fields))
      input[field] = kind === "amount" ? pick([1, 1, 2, 5, 60]) : pick(["a", "b", "house"]);
    const text = `${command.tag}(${JSON.stringify(input)})`;
    steps.push(Story.when(new module[command.tag](input)));
    steps.push(
      probe(({ internals, instances }) =>
        Effect.gen(function* () {
          sent.push(text);
          const world: Record<string, Array<unknown>> = {};
          for (const name of meta.aggregates) world[name] = [];
          for (const { aggregate, id } of instances) {
            const store = internals.aggregates.get(aggregate)!;
            const { state } = yield* store.state(id);
            const events = store.events ? yield* store.events(id) : [];
            world[aggregate]!.push({ id, state, events: events.map((each) => each.event) });
          }
          for (const rule of meta.rules) {
            if (violated.has(rule.name)) continue;
            if (!model.invariants[rule.name](world)) violated.set(rule.name, [...sent]);
          }
        }),
      ),
    );
  }
  const exit = await Effect.runPromiseExit(story(...steps) as Effect.Effect<void, Error, never>);
  // A story ends by asking that every event was asserted: these assert none, so that is not a failure.
  if (
    exit._tag === "Failure" &&
    !String(exit.cause).includes("committed events no step asserts") &&
    failures.length < 3
  )
    failures.push(String(exit.cause).slice(0, 400));
}

// The same, with commands landing where they can on a real platform: before what reacts to
// the last one has run, and between two steps of a saga. Each rule is called wherever
// nothing is left to react, which is where a model's rule is said to hold.
const between = new Map<string, ReadonlyArray<string>>();
// Each command a reaction sends is a turn of its own: a policy that sends two is two.
const apart = Story.make(model, {
  ...(module.Live ? { layer: module.Live } : {}),
  apart: true,
} as never) as (...steps: ReadonlyArray<unknown>) => Effect.Effect<void, Error>;
for (let walk = 0; walk < walks; walk++) {
  const next = random(seed * 104729 + walk);
  const pick = <T>(from: ReadonlyArray<T>): T => from[Math.floor(next() * from.length)]!;
  const sent: Array<string> = [];
  const exit = await Effect.runPromiseExit(
    apart(
      loose,
      probe(({ internals, control, committed }) =>
        Effect.gen(function* () {
          // A story is run once for each order of its concurrent work: each starts over.
          sent.length = 0;
          const look = Effect.gen(function* () {
            const world: Record<string, Array<unknown>> = {};
            for (const name of meta.aggregates) world[name] = [];
            for (const { aggregate, id } of committed()) {
              const store = internals.aggregates.get(aggregate)!;
              const { state } = yield* store.state(id);
              const events = store.events ? yield* store.events(id) : [];
              world[aggregate]!.push({ id, state, events: events.map((each) => each.event) });
            }
            for (const rule of meta.rules) {
              if (between.has(rule.name)) continue;
              if (!model.invariants[rule.name](world)) between.set(rule.name, [...sent]);
            }
          });
          let commands = 0;
          for (let turn = 0; turn < length * 8; turn++) {
            if (commands < length && next() < 0.45) {
              const command = pick(meta.commands);
              const input: Record<string, unknown> = {};
              for (const [field, kind] of Object.entries(command.fields))
                input[field] =
                  kind === "amount" ? pick([1, 1, 2, 5, 60]) : pick(["a", "b", "house"]);
              sent.push(`${command.tag}(${JSON.stringify(input)})`);
              commands++;
              // A command that is refused is one that landed and did nothing.
              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the command is of a model written at run time: what it rejects with has no type here
              yield* internals.commands
                .get(command.tag)!
                .send(new module[command.tag](input), { commandId: `walk:${turn}` })
                .pipe(Effect.ignore);
            } else if (yield* control.step) sent.push("(one reaction runs)");
            else if (commands >= length) break;
            if (yield* control.idle) yield* look;
          }
          yield* control.drain;
          yield* look;
        }).pipe(Effect.mapError(String)),
      ),
    ) as Effect.Effect<void, Error, never>,
  );
  if (
    exit._tag === "Failure" &&
    !String(exit.cause).includes("committed events no step asserts") &&
    failures.length < 3
  )
    failures.push(`between: ${String(exit.cause).slice(0, 400)}`);
}
const simMillis = Math.round(performance.now() - simBegan);

const began = performance.now();
const verified = await Effect.runPromise(
  Verify.replayed(model, { source: file, apis: [api] }).pipe(Effect.provide(NodeServices.layer)),
).then(
  (report) => ({ report }),
  (error: unknown) => ({ failed: String(error).slice(0, 600) }),
);
const millis = Math.round(performance.now() - began);

// A search skips a rule that is proved. This one looks at every rule all the same, with
// delivery going wrong as it can: an event given twice, a saga's step run twice, a reaction
// run late. The real runs above have none of that, so only this finds a proof that
// forgot it.
const rechecked = await Effect.runPromise(
  Explore.report(model, { source: file, apis: [api], depth: 2, recheck: true }).pipe(
    Effect.provide(NodeServices.layer),
  ),
).then(
  (report) => ({
    disagreements: report.disagreements,
    broken: report.rules.flatMap((rule) => (rule.proved && rule.broken ? [rule.name] : [])),
  }),
  (error: unknown) => ({
    disagreements: [`recheck failed: ${String(error).slice(0, 300)}`],
    broken: [] as Array<string>,
  }),
);

console.log(
  JSON.stringify({
    seed,
    model: meta.model,
    features: meta.features,
    millis,
    simMillis,
    simFailures: failures,
    disagreements: rechecked.disagreements,
    ...("failed" in verified ? { failed: verified.failed } : {}),
    rules: meta.rules.map((rule) => {
      const found =
        "report" in verified
          ? verified.report.rules.find((each) => each.name === `${meta.model}.${rule.name}`)
          : undefined;
      return {
        name: rule.name,
        shape: rule.shape,
        standing: found?.standing ?? "missing",
        // Why it is not proved, without the file it points into.
        why:
          found?.standing === "checked" && found.unproved
            ? `${found.unproved.by.replace(/^[A-Z][a-z]+\.(Open|Fill|Draw|Close|Ask|Finish|Drop)[A-Z][a-z]+$/, "$1")}: ${
                "reason" in found.unproved.verdict
                  ? String(found.unproved.verdict.reason).replace(/\S+\.model\.ts:\d+: /, "")
                  : found.unproved.verdict._tag
              }`
            : undefined,
        // Broken only where a command lands between an event and what reacts to it.
        between: violated.has(rule.name) ? undefined : between.get(rule.name),
        run: violated.has(rule.name)
          ? violated.get(rule.name)
          : between.has(rule.name)
            ? between.get(rule.name)
            : rechecked.broken.includes(rule.name) ||
                rechecked.disagreements.some((text) => text.includes(rule.name))
              ? ["a search that looks again at proved rules breaks it"]
              : undefined,
      };
    }),
  }),
);
process.exit(0);
