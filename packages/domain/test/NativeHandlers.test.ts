import * as fs from "node:fs";
import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Coupons, CouponsApi } from "./fixtures/Coupon.model.ts";
import { Counters, CountersApi, Watched, WatchedApi } from "./fixtures/Numbered.model.ts";
import { Postmarks, PostmarksApi } from "./fixtures/Postmark.model.ts";

// What the engine says of a model rests on its reading the model's code as JavaScript runs
// it. Here every fixture model is searched, the calls of each `decide` and each rule the
// search made are written down, and each is made again of the real function: the code has
// to come to what the engine read. Nothing of the engine is in the second call.

const dir = new URL("./fixtures/", import.meta.url);

it.effect(
  "every call of a handler the engine makes comes to what the code itself makes of it",
  () =>
    Effect.gen(function* () {
      const files = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith(".model.ts"))
        .sort();
      let same = 0;
      let models = 0;
      const differs: Array<string> = [];
      const left: Array<string> = [];
      const unsearched: Array<string> = [];
      for (const file of files) {
        const source = new URL(file, dir);
        const module = (yield* Effect.promise(() => import(source.pathname))) as Record<
          string,
          unknown
        >;
        const found = Object.entries(module).filter(
          (entry): entry is [string, { readonly modelName: string }] =>
            typeof entry[1] === "function" &&
            typeof (entry[1] as { modelName?: unknown }).modelName === "string" &&
            Array.isArray((entry[1] as { aggregates?: unknown }).aggregates),
        );
        for (const [name, model] of found) {
          const apis = Object.values(module).filter(
            (value) =>
              typeof value === "function" && (value as { model?: unknown }).model === model,
          );
          if (apis.length === 0) continue;
          const id = `${file.replace(".model.ts", "")}.${name}`;
          const report = yield* Native.check(model as never, {
            source,
            apis: apis as never,
            limit: 20_000,
            proofs: false,
            samples: 6,
          }).pipe(Effect.result);
          if (report._tag === "Failure") {
            unsearched.push(id);
            continue;
          }
          models++;
          const held = Verify.handlers(model, (report.success.samples ?? []) as never);
          same += held.same;
          differs.push(...held.differs.map((one) => `${id}: ${one}`));
          left.push(...held.left.map((one) => `${id}: ${one}`));
        }
      }
      process.stderr.write(
        `handlers: ${models} models, ${same} calls the code makes the same of, ${left.length} kinds of call it is not asked alone, ${unsearched.length} models not searched\n`,
      );
      expect(differs, "the engine read a handler otherwise than the code runs").toEqual([]);
      expect(models).toBeGreaterThan(60);
      expect(same).toBeGreaterThan(1_000);
    }).pipe(Effect.provide(NodeServices.layer)),
  600_000,
);

it("a call the code makes something else of is said", () => {
  const made = Effect.runPromise(
    Effect.promise(() => import(new URL("Language.model.ts", dir).pathname)),
  );
  return made.then((module) => {
    const model = (module as Record<string, unknown>).Language as {
      readonly aggregates: ReadonlyArray<{ readonly aggregateName: string }>;
    };
    const aggregate = model.aggregates[0]!.aggregateName;
    const held = Verify.handlers(model, [
      {
        kind: "rule",
        rule: `${aggregate}.NoSuchRule`,
        aggregate,
        transition: false,
        before: {},
        after: {},
        command: { _tag: "None" },
        events: [],
        held: true,
      },
    ]);
    expect(held.same).toBe(0);
    expect(held.left).toHaveLength(1);
  });
});

it.effect(
  "a time an event keeps is the same time to the engine and to the code, in UTC and in a zone",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Postmarks, {
        source: new URL("Postmark.model.ts", dir),
        apis: [PostmarksApi],
        proofs: false,
        samples: 6,
      });
      const held = Verify.handlers(Postmarks, (report.samples ?? []) as never);
      expect(held.differs).toEqual([]);
      expect(held.left).toEqual([]);
      expect(held.same).toBeGreaterThan(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "evolve is told the number of each event and its stream, and a view's envelope is not misread",
  () =>
    Effect.gen(function* () {
      const source = new URL("Numbered.model.ts", dir);
      const report = yield* Native.check(Counters, {
        source,
        apis: [CountersApi],
        proofs: false,
        samples: 6,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        First: "reached",
        Named: "reached",
        "Counter.TheLastIsHowMany": "checked",
        "Counter.NeverTwo": "broken",
      });
      const held = Verify.handlers(Counters, (report.samples ?? []) as never);
      expect(held.differs).toEqual([]);
      // The number is not one the engine gives a view: it says so, and proves nothing of it.
      const watched = yield* Native.check(Watched, { source, apis: [WatchedApi] });
      const rule = watched.rules.find((one) => one.name === "NeverNumbered");
      expect(rule?.standing).not.toBe("proved");
      expect(JSON.stringify(watched.unread)).toContain(".seq of what a handler is given");
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "an input held to a pattern, or to another check the engine makes no value of, is sent",
  () =>
    Effect.gen(function* () {
      // Sent to the real model too, whose schemas refuse what they do not allow.
      const report = yield* Verify.report(Coupons, {
        source: new URL("Coupon.model.ts", dir),
        apis: [CouponsApi],
        proofs: false,
        depth: 3,
        real: {},
      });
      expect(report.undone).toEqual([]);
      expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        "Coupons.TwoAreIssued": "reached",
        "Coupon.IsWorthDozens": "checked",
        "Coupon.UsedOnce": "broken",
      });
      const broken = report.rules.find((rule) => rule.name === "Coupon.UsedOnce");
      expect(broken?.trace?.join(" ")).toMatch(/"code":"C-[0-9]{4}"/);
      // Nor does a proof have the search send what a schema refuses: `worth: 1` is no dozen.
      const proved = yield* Native.check(Coupons, {
        source: new URL("Coupon.model.ts", dir),
        apis: [CouponsApi],
        exact: true,
        limit: 500,
      });
      expect(proved.rules.find((rule) => rule.name === "Coupon.IsWorthDozens")?.standing).toBe(
        "checked",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);
