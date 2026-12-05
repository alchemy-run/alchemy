# @alchemy.run/formal-effect

Symbolic execution for Effect code. It replaces a function's inputs with symbols, reads the source on them along every branch, and asks an SMT solver ([Z3](https://github.com/Z3Prover/z3)) what can happen on each.

It is the engine behind [`@alchemy.run/domain`](https://alchemy.run/domain)'s `Prove`, `Explore` and `Verify`, and works on plain functions on its own.

```sh
npm install @alchemy.run/formal-effect effect
```

## The idea

Take a function:

```typescript
const fee = (input: { amount: number }) =>
  input.amount > 100 ? 5 : 0;
```

**1. The input becomes a symbol.** The prover does not pick an amount. It puts a symbol in its place, here written `α`, which stands for every integer at once:

```
fee({ amount: α })
```

**2. The source is read on the symbol.** JavaScript cannot run `α > 100`, so the prover has an interpreter of its own that reads the function's source. Nothing says which way `α > 100` goes, so it goes both ways:

```
α > 100 ?
├─ yes  →  5
└─ no   →  0
```

**3. Each way is a path.** A path is what the symbol must be to get there, and what the function then gives:

```
path 1   α > 100    gives 5
path 2   α <= 100   gives 0
```

Those two lines are what `fee` does on every amount.

**4. A solver answers questions about a path.** Ask whether the fee is always under the amount, `fee < α`:

```
path 1   α > 100,  is 5 < α ?   always: proved
path 2   α <= 100, is 0 < α ?   no: α = 0 breaks it
```

On path 1 no integer breaks the rule, so it is proved there. On path 2 the solver finds the integer that does.

The terms used below:

| Term | Meaning |
| --- | --- |
| symbolic value | A symbol in place of a value, like `α`. |
| interpreter | What reads the source on symbols. |
| path | One way through the code, with what the symbols must be to take it. |
| run | The notebook of one path: its symbols and its conditions. |
| solver | Z3, which says whether any values of the symbols fit a set of conditions. |

## Check that functions are read

`Prove.check` takes a file and the functions in it to check, each with the schema of its input. It reads each one on any input of that schema:

```typescript
// src/Fee.ts
import * as Schema from "effect/Schema";

export const Amount = Schema.Struct({
  amount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
});

export const fee = (input: typeof Amount.Type) => (input.amount > 100 ? 5 : 0);
```

```typescript
// test/Fee.test.ts
import * as Prove from "@alchemy.run/formal-effect/Prove";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Amount } from "../src/Fee.ts";

it.effect("fee is read on every path", () =>
  Effect.gen(function* () {
    const [report] = yield* Prove.check({
      source: new URL("../src/Fee.ts", import.meta.url),
      functions: { fee: Amount },
    });
    expect(report).toEqual({
      name: "fee",
      paths: 2,
      complete: true,
      unread: [],
      bounded: [],
      compared: 2,
      uncompared: 0,
      unordered: 0,
      differs: [],
      dies: [],
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);
```

The function may return a value or an Effect. One that fails, sleeps, races or runs fibers is read too.

### Why it also runs the real function

The interpreter is an imitation of JavaScript and of Effect's modules. If the imitation were wrong, a proof would be about code you did not write. So for each path the prover asks the solver for one real input that takes it, runs the real function on that input, and compares what it gave with what the interpreter read. `compared` counts the paths checked this way.

The proof is the reading and the solver. The real run only checks the reading.

### The report

| Field | What it says |
| --- | --- |
| `paths` | How many paths the function has. |
| `complete` | Whether every path was taken. A function of more than 4096 paths is not. |
| `unread` | Code a path some input takes, which the prover does not read, each with its file, line and reason. |
| `bounded` | Lists a path gave only a few items: what it found says nothing of longer ones. |
| `compared` | Paths whose input was run on the real function. |
| `uncompared` | Paths whose input could not be built or run. |
| `unordered` | How many of those take a hash set's items in an order the real one does not give. |
| `differs` | Each path where the real function does other than what the prover read. |
| `dies` | Inputs the function dies on, each with what the real one threw. |

A function is read when `complete` is true and `unread`, `differs` and `uncompared` are empty.

### The clock

A function that reads the clock is not read unless the time is an input. With `clock: true` the time is any the solver picks, and the real function runs at that time:

```typescript
yield* Prove.check({ source, functions: { elapsed: Input }, clock: true });
```

### Functions not to read

Name a pure function the prover cannot read, or should not, as `opaque`. A call is then a value it does not look inside, and the same value for the same arguments:

```typescript
yield* Prove.check({ source, functions: { receipt: Order }, opaque: [slugify] });
```

## Prove a rule

`Prove.check` says whether code is read. To prove a rule about it, use the parts it is made of. There are five:

| Part | What it is |
| --- | --- |
| `Source.loader` | Parses a file and the files it imports. |
| `Interpreter.make` | Reads code on symbolic values. |
| `Value.Run` | One path's notebook: the symbols made on it, the conditions its branches require, and which side it took at each. |
| `Symbolic.symbolic` | A symbolic value of a schema, written into a run. |
| `Solve.solve` | Asks the solver whether any input on a run's path makes a condition false. |

A rule is a function that returns a boolean:

```typescript
// src/Fee.ts
export const feeIsUnderTheAmount = (input: typeof Amount.Type) => fee(input) < input.amount;
```

Read it on every path, and on each ask whether it can be false:

```typescript
import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import * as Smt from "@alchemy.run/formal-effect/Smt";
import * as Solve from "@alchemy.run/formal-effect/Solve";
import * as Source from "@alchemy.run/formal-effect/Source";
import * as Symbolic from "@alchemy.run/formal-effect/Symbolic";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";
import { Amount } from "./Fee.ts";

const check = Effect.fn(function* (file: string) {
  const loader = yield* Source.loader();
  const module = yield* loader.load(file);
  const solver = yield* Smt.solver;
  const interpreter = yield* Interpreter.make(loader, new Value.Run([]));
  const site: Value.Site = { module, node: module.program };
  const answers: Array<unknown> = [];

  let prefix: ReadonlyArray<number> | undefined = [];
  while (prefix) {
    // One run is one path.
    const run = new Value.Run(prefix);
    interpreter.current.run = run;

    // The amount, as a symbol: any amount the schema allows.
    const input = Symbolic.symbolic(Symbolic.typeOf(Amount)!, "input", run);

    // Read the rule's source on it.
    const rule = yield* interpreter.evaluate(
      { type: "Identifier", name: "feeIsUnderTheAmount", start: 0, end: 0 },
      interpreter.moduleEnv(module),
    );
    const result = yield* interpreter.call(rule, [input], site);

    // The formula for "the rule holds", and whether an input on this path makes it false.
    const holds = yield* interpreter.truth(result, site);
    const answer = yield* Solve.solve(solver, run, holds);
    answers.push(answer._tag === "Sat" ? Object.fromEntries(answer.model) : answer._tag);

    // The next path flips the last choice this one made.
    prefix = Value.nextPrefix(run.taken);
  }
  return answers;
});
```

It returns one answer for each path:

```typescript
["Unsat", { "|input.amount|": 0 }];
```

The prover names the symbol after where it came from: `α` above is `input.amount` here.

- **Path 1**, amounts over a hundred: `Unsat`. No amount there breaks the rule, so it is proved on that path.
- **Path 2**, the others: an amount of `0`. The fee is nothing, which is not under an amount of nothing. The rule is false, and this is the input that shows it.

`check` needs a `FileSystem`, a `Path` and a `Scope`: provide `NodeServices.layer` and run it with `Effect.scoped`.

To assume something before the code runs, write it into the run with `run.assume(formula)`. That is how a proof by induction starts from "the rule held before".

## Teach it your library

The prover knows JavaScript and Effect's modules. It stops, and says where, at anything else: a function of your library, a class your library makes, a service of yours. A **plugin** teaches it those. Each part is optional:

```typescript
import * as Plugin from "@alchemy.run/formal-effect/Plugin";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as Effect from "effect/Effect";

const Ledger: Plugin.Plugin = {
  // What a function does to symbolic values, by `module:path`.
  models: {
    "my-ledger:cents": ([dollars], site) =>
      dollars?._tag === "Num"
        ? Effect.succeed(Value.num(dollars.value * 100))
        : Effect.fail(Value.notTranslated(site, "cents of an amount an input holds")),
  },
  // A class the code constructs: an instance is its fields, each checked against its schema.
  classes: (cls) =>
    isEntry(cls) ? { kind: "Entry", tag: cls.tag, fields: cls.fields, fails: false } : undefined,
  // A context tag whose value is an input: what the code reads from it is any value of the schema.
  inputs: (tag) => (isSession(tag) ? { key: tag.key, schema: tag.schema } : undefined),
};
```

| Part | What it teaches |
| --- | --- |
| `models` | What a function does to symbolic values. They come before the prover's own. |
| `classes` | Classes the code constructs with `new` or `.make`. With `fails`, `yield*` on an instance fails with it. |
| `inputs` | Context tags whose values are inputs of the code. |
| `services` | What `yield*` on a class gives. |
| `calls` | What calling a function the prover does not read gives. |
| `identify` | A class as text two loads of one file agree on, for a test runner that loads a file twice. |
| `clockless` | Where the code reads no clock, as a report says it. |

Pass plugins to `Prove.check`:

```typescript
yield* Prove.check({ source, functions: { charge: Order }, plugins: [Ledger] });
```

Where two plugins know a value, the first one given says what it is.

With the parts, `Interpreter.make` and `Source.loader` read their plugins from a Layer, once, when they are made:

```typescript
const interpreter = yield* Interpreter.make(loader, run).pipe(Effect.provide(Plugin.layer(Ledger)));
```

## How Domain uses it

`@alchemy.run/domain` asks one question of an aggregate: can a command break an invariant? It answers with the parts above, in this order, for every path of every command:

1. Make a symbolic state of the aggregate's schema, and `assume` every invariant holds on it.
2. Make a symbolic command, and read `decide` on the two.
3. Read `evolve` on the state and each event `decide` gave.
4. Read each invariant on the state that results, and ask the solver whether it can be false.
5. Run the real aggregate on an input of the path, and compare.

Domain's events, rejections, commands and request contexts are not Effect's, so Domain is a plugin: `classes` says what each of its classes is, and `inputs` that a request context's value is an input.

## What it reads

- The language: expressions, statements, patterns, classes, closures, generators, `try` and `catch`.
- Effect's modules, each function modelled: `Effect`, `Option`, `Result`, `Array`, `Record`, `String`, `Number`, `BigDecimal`, `DateTime`, `Duration`, `HashMap`, `HashSet`, `Schema`, `Match`, `Stream`, `Sink`, `Ref`, `Fiber`, `Schedule`, `Queue`, `Scope`, `Layer` and more.
- Time: a sleep, a time limit, a race and a schedule end in the order their durations give, on a clock that passes only when nothing can run.

What it does not read, it reports: the file, the line and the reason. It never reads code as something else.
