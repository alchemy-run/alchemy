// How verification scales with the size of a model. Writes models of a known shape at
// growing sizes, verifies each, and prints how long the proofs and the search took, how
// many states the search visited, and how many rules were proved.
//
//   node bench/scale.mts                   every size, and the bank at each depth
//                                          (each proved from the start: nothing is cached)
//   SCALE_SIZES=1,2,4 node bench/scale.mts some sizes
//   SCALE_LIMIT=200000                     the most states one search visits (200,000)
//
// A model of size N is a chain of N stores. Each holds a whole number between nothing and
// a cap, is opened, filled and drawn from, and refuses what would take it past either.
// What one store gives up a policy puts into the next. Its rules: each store's own
// invariants, one rule of the model per store that holds of every instance, one that adds
// up what it was given, and one that joins it to the store before it by id. The models are
// written to `.cache/scale/`, which git ignores.
//
// Each size is verified twice: with proofs and a search, as `Verify.model` does, and by a
// search alone, to show what the proofs save. Times are the clock's, in this process.
import { mkdirSync, writeFileSync } from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";

const sizes = (process.env.SCALE_SIZES ?? "1,2,4,8,16,24,32").split(",").map(Number);
const limit = Number(process.env.SCALE_LIMIT ?? 200_000);
const dir = new URL("../.cache/scale/", import.meta.url);
mkdirSync(dir, { recursive: true });

const chain = (size: number): string => {
  const names = Array.from({ length: size }, (_, at) => `Store${at + 1}`);
  const stores = names
    .map(
      (name) => `
export class ${name}Opened extends Domain.Event("${name}Opened", {}) {}
export class ${name}Filled extends Domain.Event("${name}Filled", { amount: Amount }) {}
export class ${name}Drawn extends Domain.Event("${name}Drawn", { amount: Amount }) {}
export class ${name}Refused extends Domain.Rejection("${name}Refused", {}) {}
export class Open${name} extends Domain.Command("Open${name}", {
  input: { id: Schema.String },
  events: [${name}Opened],
  rejects: [${name}Refused],
}) {}
export class Fill${name} extends Domain.Command("Fill${name}", {
  input: { id: Schema.String, amount: Amount },
  events: [${name}Filled],
  rejects: [${name}Refused],
}) {}
export class Draw${name} extends Domain.Command("Draw${name}", {
  input: { id: Schema.String, amount: Amount },
  events: [${name}Drawn],
  rejects: [${name}Refused],
}) {}
export class ${name} extends Domain.Aggregate("${name}", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("New", {}),
    Schema.TaggedStruct("Open", { held: Held }),
  ]),
  initial: { _tag: "New" },
  commands: [Open${name}, Fill${name}, Draw${name}],
  keyOf: (cmd) => cmd.id,
  invariants: {
    NeverOverdrawn: (s) => s._tag === "New" || s.held >= 0,
    UnderItsCap: (s) => s._tag === "New" || s.held <= CAP,
  },
  decide: {
    Open${name}: (s) => (s._tag === "New" ? [new ${name}Opened({})] : new ${name}Refused()),
    Fill${name}: (s, cmd) =>
      s._tag === "Open" && s.held + cmd.amount <= CAP
        ? [new ${name}Filled({ amount: cmd.amount })]
        : new ${name}Refused(),
    Draw${name}: (s, cmd) =>
      s._tag === "Open" && cmd.amount <= s.held
        ? [new ${name}Drawn({ amount: cmd.amount })]
        : new ${name}Refused(),
  },
  evolve: {
    ${name}Opened: () => ({ _tag: "Open" as const, held: 0 }),
    ${name}Filled: (s, e) => (s._tag === "Open" ? { ...s, held: s.held + e.amount } : s),
    ${name}Drawn: (s, e) => (s._tag === "Open" ? { ...s, held: s.held - e.amount } : s),
  },
}) {}`,
    )
    .join("\n");
  const policies = names
    .slice(1)
    .map(
      (name, at) => `
/** What ${names[at]} gives up is put into ${name}. */
export class ${names[at]}To${name} extends Domain.Policy("${names[at]}To${name}", { from: ${names[at]}, on: [${names[at]}Drawn] }) {}
export const ${names[at]}To${name}Live = ${names[at]}To${name}.toLayer(
  Effect.gen(function* () {
    const next = yield* ${name};
    return Effect.fn(function* ({ source, event }) {
      yield* next
        .send(new Fill${name}({ id: source.id, amount: event.amount }))
        .pipe(Effect.catchTag("${name}Refused", () => Effect.void));
    });
  }),
);`,
    )
    .join("\n");
  const rules = names
    .map((name, at) => {
      const own = `
    ${name}EveryOneHolds: (m) => m.${name}.every((each) => each.state._tag === "New" || each.state.held >= 0),
    ${name}HoldsWhatCameIn: (m) =>
      total(m.${name}.map((each) => (each.state._tag === "New" ? 0 : each.state.held))) ===
      total(m.${name}.flatMap((each) => each.events.flatMap((e) => (e._tag === "${name}Filled" ? [e.amount] : [])))) -
      total(m.${name}.flatMap((each) => each.events.flatMap((e) => (e._tag === "${name}Drawn" ? [e.amount] : [])))),`;
      // Every store after the first that holds anything was given it by the one before.
      const joined =
        at === 0
          ? ""
          : `
    ${name}FedByTheOneBefore: (m) =>
      m.${name}.every((each) => each.state._tag === "New" || each.state.held === 0 ||
        m.${names[at - 1]}.some((other) => other.id === each.id && other.state._tag === "Open")),`;
      return own + joined;
    })
    .join("");
  return `// Written by bench/scale.mts. Do not edit: run it again.
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const CAP = 1000;
const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const Held = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: CAP }));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);
${stores}
${policies}

export class Chain extends Domain.Model("Chain", {
  aggregates: [${names.join(", ")}],
  policies: [${names
    .slice(1)
    .map((name, at) => `${names[at]}To${name}`)
    .join(", ")}],
  invariants: {${rules}
  },
}) {}

export class ChainApi extends Domain.Api("ChainApi", {
  model: Chain,
  commands: [${names.flatMap((name) => [`"Open${name}"`, `"Fill${name}"`, `"Draw${name}"`]).join(", ")}],
}) {}
`;
};

interface Measured {
  readonly ms: number;
  readonly states: number;
  readonly complete: boolean;
  readonly standing: Record<string, number>;
}

const measure = (
  model: unknown,
  source: URL | string,
  apis: ReadonlyArray<unknown>,
  options: object,
) =>
  Effect.gen(function* () {
    const started = performance.now();
    const report = (yield* Native.check(
      model as never,
      {
        source,
        apis: apis as never,
        limit,
        // Nothing kept from an earlier run: each is proved from the start.
        cache: false,
        ...options,
      } as never,
    )) as unknown as {
      readonly rules: ReadonlyArray<{ readonly standing: string }>;
      readonly states: number;
      readonly complete: boolean;
    };
    const standing: Record<string, number> = {};
    for (const rule of report.rules) standing[rule.standing] = (standing[rule.standing] ?? 0) + 1;
    return {
      ms: performance.now() - started,
      states: report.states,
      complete: report.complete,
      standing,
    } satisfies Measured;
  });

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const said = (standing: Record<string, number>) =>
  Object.entries(standing)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(", ");

/** A line of the tables, printed as it is measured. */
const say = (line: string) => process.stdout.write(`${line}\n`);

const program = Effect.gen(function* () {
  say(
    "| Stores | Commands | Rules | Proved | Verify (proofs + search) | States | Search alone | States | Search ran out |",
  );
  say("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const size of sizes) {
    const file = new URL(`Chain${size}.model.ts`, dir);
    writeFileSync(file, chain(size));
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, unknown>;
    const apis = [module.ChainApi];
    const proved = yield* measure(module.Chain, file, apis, { proofs: true, depth: 2 });
    const searched = yield* measure(module.Chain, file, apis, { proofs: false, depth: 2 });
    const rules = Object.values(proved.standing).reduce((sum, count) => sum + count, 0);
    say(
      `| ${size} | ${size * 3} | ${rules} | ${proved.standing.proved ?? 0} | ${seconds(proved.ms)} | ${proved.states} | ${seconds(searched.ms)} | ${searched.states} | ${searched.complete ? "yes" : "no"} |`,
    );
    say(`|  |  |  | ${said(proved.standing)} |  |  |  |  |  |`);
  }

  // One size, searched deeper: the search grows with the depth, and a proof does not.
  {
    const size = 4;
    const file = new URL(`Chain${size}.model.ts`, dir);
    writeFileSync(file, chain(size));
    const module = (yield* Effect.promise(() => import(file.pathname))) as Record<string, unknown>;
    say(
      `\n| ${size} stores, search depth | Verify | States | Search alone | States | Search ran out |`,
    );
    say("| --- | --- | --- | --- | --- | --- |");
    for (const depth of [1, 2, 3, 4, 5, 6]) {
      const proved = yield* measure(module.Chain, file, [module.ChainApi], { proofs: true, depth });
      const searched = yield* measure(module.Chain, file, [module.ChainApi], {
        proofs: false,
        depth,
      });
      say(
        `| ${depth} | ${seconds(proved.ms)} | ${proved.states} | ${seconds(searched.ms)} | ${searched.states} | ${searched.complete ? "yes" : "no"} |`,
      );
    }
  }

  // The example bank, at each search depth.
  const bank = new URL("../../../examples/cloudflare-domain/packages/domain/src/", import.meta.url);
  const at = (path: string) => Effect.promise(() => import(new URL(path, bank).pathname));
  const model = (yield* at("Bank.model.ts")) as Record<string, unknown>;
  const customer = (yield* at("CustomerApi.api.ts")) as Record<string, unknown>;
  const support = (yield* at("SupportApi.api.ts")) as Record<string, unknown>;
  const fraud = (yield* at("Fraud/FraudCheck.external.ts")) as Record<string, unknown>;
  const payments = (yield* at("Settlement/Payments.external.ts")) as Record<string, unknown>;
  const actor = (yield* at("CurrentActor.context.ts")) as Record<string, unknown>;
  say("\n| Bank, search depth | Rules | Proved | Verify | States | Search ran out |");
  say("| --- | --- | --- | --- | --- | --- |");
  for (const depth of [1, 2, 3, 4]) {
    const found = yield* measure(
      model.Bank,
      new URL("Bank.model.ts", bank),
      [customer.CustomerApi, support.SupportApi],
      {
        proofs: true,
        depth,
        rewrites: false,
        externals: [fraud.FraudCheck, payments.Payments],
        contexts: [
          [
            actor.CurrentActor,
            { _tag: "Customer", customerId: "a" },
            { _tag: "Agent", agentId: "a" },
          ],
        ],
        scope: {
          ids: ["a", "b"],
          numbers: [1, 2000],
          fields: {
            transferId: ["t"],
            accountId: ["a-main", "b-main"],
            from: ["a-main", "b-main"],
            to: ["a-main", "b-main"],
            customerId: ["a", "b"],
            username: ["u"],
            name: ["n"],
            owner: ["n"],
            reason: ["r"],
            settlementId: ["s"],
          },
        },
      },
    );
    const rules = Object.values(found.standing).reduce((sum, count) => sum + count, 0);
    say(
      `| ${depth} | ${rules} | ${found.standing.proved ?? 0} | ${seconds(found.ms)} | ${found.states} | ${found.complete ? "yes" : "no"} |`,
    );
  }
});

await Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer)));
process.exit(0);
