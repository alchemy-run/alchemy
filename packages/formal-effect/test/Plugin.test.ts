import * as Brands from "@alchemy.run/formal-effect/Brands";
import * as Interpreter from "@alchemy.run/formal-effect/Interpreter";
import * as Plugin from "@alchemy.run/formal-effect/Plugin";
import * as Prove from "@alchemy.run/formal-effect/Prove";
import type { Loader } from "@alchemy.run/formal-effect/Source";
import * as Value from "@alchemy.run/formal-effect/Value";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Input } from "./fixtures/Clock.ts";
import { make, outcome, site } from "./models/harness.ts";

// What a library built on the prover plugs into it, and what it calls of it:
// no table writes these, as no plain function needs them.

const loader = { opaque: () => undefined } as unknown as Loader;
const interpreter = (...plugins: ReadonlyArray<Plugin.Plugin>) =>
  Interpreter.makeUnsafe(loader, new Value.Run([]), plugins);

class Ledger {}
const ledger = (n: number): Plugin.Plugin => ({
  services: (host) => (host === Ledger ? Value.num(n) : undefined),
});

it.effect("yield* on a service a plugin knows gives what the plugin says", () =>
  Effect.gen(function* () {
    const reading = interpreter(ledger(7));
    expect(yield* reading.settle({ _tag: "Host", value: Ledger, name: "Ledger" }, site)).toEqual(
      Value.num(7),
    );
  }),
);

it.effect("plugins a Layer gives add up, and the first that knows a value says what it is", () =>
  Effect.gen(function* () {
    const reading = yield* Interpreter.make(loader, new Value.Run([])).pipe(
      Effect.provide(Layer.provideMerge(Plugin.layer(ledger(1)), Plugin.layer(ledger(2), {}))),
    );
    expect(yield* reading.settle({ _tag: "Host", value: Ledger, name: "Ledger" }, site)).toEqual(
      Value.num(2),
    );
    // With none, the prover knows nothing of the class.
    expect(interpreter().plugins.services(Ledger, site)).toBeUndefined();
  }),
);

it("a value used as an id is the text an opaque function gives, and any other value itself", () => {
  const reading = interpreter();
  const applied = Value.applied("idOf", String, [Value.num(1)], "is opaque");
  expect(reading.id(applied)).toMatchObject({ _tag: "Term", term: { sort: "String" } });
  expect(reading.id(Value.num(1))).toEqual(Value.num(1));
});

it("a run keeps one input of a name, and a fork starts with the inputs and conditions so far", () => {
  const run = new Value.Run([]);
  const first = run.constant("seq", "Int", true);
  expect(run.constant("seq", "Int")).toEqual(first);
  expect(run.bigs.has(first.text)).toBe(true);
  run.assume("true");
  run.assume(`(> ${first.text} 0)`);
  expect(run.conditions).toEqual([`(> ${first.text} 0)`]);
  const fork = run.fork([0]);
  expect([...fork.declarations.keys()]).toEqual([first.text]);
  expect(fork.conditions).toEqual(run.conditions);
});

it.effect("a function that reads the clock is not read where the time is not an input", () =>
  Effect.gen(function* () {
    const [elapsed] = yield* Prove.check({
      source: new URL("./fixtures/Clock.ts", import.meta.url),
      functions: { elapsed: Input },
    });
    expect(elapsed!.unread.map((each) => each.reason)).toEqual([
      "reads the clock with Clock.currentTimeMillis, where the time is not an input",
    ]);
    // Given the time, it is read.
    const [timed] = yield* Prove.check({
      source: new URL("./fixtures/Clock.ts", import.meta.url),
      functions: { elapsed: Input },
      clock: true,
    });
    expect(timed).toMatchObject({ unread: [], differs: [] });
    expect(timed!.compared).toBeGreaterThan(0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("where the time is not an input, the caller says where that is", () =>
  Effect.gen(function* () {
    const reading = interpreter({ clockless: "outside the handler" });
    const now = yield* reading.member(
      { _tag: "Lib", module: "effect/Clock", path: [] } as unknown as Value.V,
      "currentTimeMillis",
      site,
    );
    expect(yield* outcome(reading.settle(now, site))).toBe(
      "reads the clock with Clock.currentTimeMillis outside the handler, where the time is not an input",
    );
  }),
);

it.effect("a model that waits, run where no timeline is, runs on one of its own", () =>
  Effect.gen(function* () {
    const effect = yield* make("effect/Effect:succeed", [Value.num(1)]);
    const limited = yield* make("effect/Effect:timeout", [effect, Value.str("5 millis")]);
    expect(limited._tag).toBe("Effect");
    expect(yield* outcome((limited as Value.V & { readonly _tag: "Effect" }).run)).toEqual(
      Value.num(1),
    );
  }),
);

it.effect(
  "a function of a package the caller names opaque is a value the prover does not look inside",
  () =>
    Effect.gen(function* () {
      const slugify = (text: string) => text.toLowerCase();
      const reading = Interpreter.makeUnsafe(
        {
          opaque: (host: unknown) =>
            host === slugify ? { name: "slugify", call: slugify } : undefined,
          assume: () => undefined,
        } as unknown as Loader,
        new Value.Run([]),
      );
      const called = yield* reading.call(
        { _tag: "Lib", module: "slugs", path: ["slugify"], host: slugify } as unknown as Value.V,
        [Value.str("A")],
        site,
      );
      expect(called).toMatchObject({ _tag: "Applied", name: "slugify", why: "is opaque" });
    }),
);

it.effect(
  "two waits an input decides, run where no timeline is, are ordered on the run that reads them",
  () =>
    Effect.gen(function* () {
      const run = new Value.Run([]);
      const span = (name: string) =>
        Brands.duration({ _tag: "Term", term: run.constant(name, "Int") });
      const sleep = yield* make("effect/Effect:sleep", [span("slept")]);
      const limited = yield* make("effect/Effect:timeout", [sleep, span("limit")]);
      expect(limited._tag).toBe("Effect");
      // Which ends first is a condition of the inputs: the run takes a side.
      yield* outcome((limited as Value.V & { readonly _tag: "Effect" }).run);
    }),
);

// A request context, as a library built on the prover declares one: a tag
// with the schema of what it provides.
class Tenant {
  static readonly key = "app/Tenant";
  static readonly schema = Schema.Struct({ id: Schema.String });
}
const contexts: Plugin.Plugin = {
  inputs: (tag) => (tag === Tenant ? { key: Tenant.key, schema: Tenant.schema } : undefined),
};

it.effect(
  "Effect.serviceOption of a request context is there or not as the inputs say, and its value an input",
  () =>
    Effect.gen(function* () {
      const asked = (there: boolean) =>
        Effect.gen(function* () {
          const run = new Value.Run([]);
          const reading = Interpreter.makeUnsafe(loader, run, [contexts]);
          run.branch(run.constant("app/Tenant is there", "Bool").text, there);
          const option = yield* reading.call(
            { _tag: "Lib", module: "effect/Effect", path: ["serviceOption"] } as Value.V,
            [{ _tag: "Host", value: Tenant, name: "Tenant" }],
            site,
          );
          return [yield* reading.settle(option, site), run] as const;
        });
      const [some, run] = yield* asked(true);
      expect(some).toMatchObject({ _tag: "Obj", fields: { _tag: Value.str("Some") } });
      expect(run.contexts.has("app/Tenant")).toBe(true);
      const [none, without] = yield* asked(false);
      expect(none).toEqual(Value.none);
      expect(without.contexts.size).toBe(0);
    }),
);
