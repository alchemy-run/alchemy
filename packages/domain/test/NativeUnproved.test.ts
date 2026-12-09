import * as Native from "@alchemy.run/domain/Native";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Stride, Strides, StridesApi } from "./fixtures/Stride.model.ts";

const source = new URL("./fixtures/Stride.model.ts", import.meta.url);

interface Definition {
  readonly evolve: Record<string, (state: { at: number }, event: unknown) => { at: number }>;
  readonly invariants: Record<string, (state: { at: number }) => boolean>;
}

it.effect(
  "a rule left checked says why it is not proved",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Strides, { source, apis: [StridesApi], proofs: true });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      expect(report.unread ?? []).toEqual([]);

      // A rule every step keeps is proved, and has nothing to say.
      expect(rules["Stride.NeverBehind"]).toEqual({
        name: "Stride.NeverBehind",
        kind: "aggregate",
        standing: "proved",
      });

      // One a step does not keep by itself names the command, and a state it breaks from.
      const open = rules["Stride.NeverOnFive"]!;
      expect(open.standing).toBe("checked");
      expect(open.unproved?.split("\n")).toEqual([
        "Step is not shown to keep it",
        'from a state with at = 3, by a command with id = ""',
        "the rules proved allow that state: it need not be one that is reached",
      ]);
      // The state it names is one the real code breaks the rule from, and that holds it.
      const at = Number(/a state with at = (-?\d+)/.exec(open.unproved!)![1]);
      const real = (Stride as unknown as { readonly definition: Definition }).definition;
      expect(real.invariants.NeverOnFive!({ at })).toBe(true);
      expect(real.invariants.NeverOnFive!(real.evolve.Stepped!({ at }, {}))).toBe(false);

      // One whose command a proof does not follow names the command.
      expect(rules["Tag.NeverLong"]).toEqual({
        name: "Tag.NeverLong",
        kind: "aggregate",
        standing: "checked",
        unproved: "the proof does not follow NameTag: its handler has something only a search runs",
      });

      // With no proofs asked for, nothing is said of why there is none.
      const searched = yield* Native.check(Strides, { source, apis: [StridesApi], proofs: false });
      expect(searched.rules.filter((rule) => rule.unproved !== undefined)).toEqual([]);

      // A verification says it under the rule.
      const rendered = Verify.render(yield* Verify.report(Strides, { source, apis: [StridesApi] }));
      expect(rendered).toContain(
        "      Step is not shown to keep it\n      from a state with at = 3",
      );
      expect(rendered).toContain("      the proof does not follow NameTag");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
