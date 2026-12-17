import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Baskets, BasketsApi } from "./fixtures/Basket.model.ts";
import { Faces, FacesApi } from "./fixtures/Face.model.ts";
import { Stalls, StallsApi } from "./fixtures/Stalls.model.ts";

// What a proof follows, each with a rule beside it that is not so: one proved where the
// other is broken is a proof that reads the code, and not one that says yes to anything.
// `NativeCorpus.test.ts` runs the same models for real, and no run breaks what is proved.

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

const said = (report: Native.Report) =>
  Object.fromEntries(
    report.rules.map((rule) => [
      rule.name,
      rule.unproved === undefined
        ? rule.standing
        : `${rule.standing}: ${rule.unproved.split("\n")[0]}`,
    ]),
  );

it.effect(
  "a rule of a list a state holds is proved through what is put in it and taken out",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Baskets, {
        source: fixture("Basket.model.ts"),
        apis: [BasketsApi],
        proofs: true,
        // The basket's schema says its items are any whole numbers, so what a half of
        // them comes to is not shown to be one JavaScript holds exactly.
        exact: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        "Basket.CountIsNotBelowNothing": "proved",
        "Basket.EveryItemIsAbove": "proved",
        "Basket.CountIsHowMany": "proved",
        "Basket.TotalIsTheSum": "proved",
        "Basket.NoItemIsThree": "broken",
        "Basket.HoldsAtMostOne": "broken",
        // One rule a proof does not follow no longer stops the rest.
        "Basket.TheFirstIsAbove":
          "checked: the proof is not followed through the rule: line 43, a value read by its place, `list[i]` is something only a search runs",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "what is left of a division, a place in a list written out, and a text written into are proved",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Faces, {
        source: fixture("Face.model.ts"),
        apis: [FacesApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(said(report)).toEqual({
        "Face.StaysOnTheFace": "proved",
        "Face.LeftIsWithinFive": "proved",
        "Face.LeftIsNotBelowNothing": "broken",
        "Face.LabelSaysDial": "proved",
        // How long a text is counts halves of sixteen bits, which the solver does not.
        "Face.LabelIsShort":
          "checked: the proof is not followed through the rule: line 36, `.length` is something only a search runs",
        "Face.LabelIsOnlyTheWord": "broken",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);

it.effect(
  "what a rule says of every other instance is not taken where there is none",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Stalls, {
        source: fixture("Stalls.model.ts"),
        apis: [StallsApi],
        proofs: true,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(report.refuted ?? []).toEqual([]);
      expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
        // Each held of no horse and no barn, and the first horse stabled does not break it:
        // the second does. Taken as held of another horse that is not there, each was proved.
        EveryHorseIsInEveryBarn: "broken",
        EveryBarnHoldsEveryHorse: "broken",
        NoBarnIsCountedBelowNothing: "proved",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  60_000,
);
